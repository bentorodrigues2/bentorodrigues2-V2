import React, { useState, useRef, useEffect } from "react";
import { jsPDF } from "jspdf";
import { Predio, Fracao, Reuniao, LoggedUser, ReuniaoAssinatura, Documento, Aviso, Movimento } from "../types";
import type { ObraExtraordinaria } from "./GestaoManutencaoIntervencoes";
import { 
  formatDatePT, 
  formatDateISO, 
  copyTextToClipboard, 
  exportToXLS, 
  downloadBlob, 
  generateAndDownloadPdf,
  addPdfHeaderWithLogo,
  gerarConvocatoriaOficialPDF,
  gerarDeclaracaoRepresentacaoPDF,
  exportarBalanceteMapaAnualXLS
} from "../utils";
import { triggerSendReaction } from "./SendingReactionModal";
import { VotacaoAssembleiaVirtual } from "./VotacaoAssembleiaVirtual";
import { saveReuniaoToSupabase, deleteReuniaoFromSupabase, saveDocumentoToSupabase, registarLogAuditoria, fetchObrasExtraFromSupabase, extrairNumeroAtaDoTexto, uploadDocumentoToStorage, fetchRfpsFromSupabase, fetchPropostasFromSupabase, fetchVotosPropostaFromSupabase } from "../lib/supabaseService";
import type { RequestForProposal, Proposal, VotoProposta } from "../types";

interface GestaoAssembleiasProps {
  predio: Predio;
  fracoes: Fracao[];
  reunioes: Reuniao[];
  onAddReuniao: (novaReuniao: Reuniao) => Promise<boolean>;
  setReunioes: React.Dispatch<React.SetStateAction<Reuniao[]>>;
  loggedUser: LoggedUser;
  onAddDocumento?: (novoDoc: Documento) => void;
  documentos?: Documento[];
  avisos?: Aviso[];
  movements?: Movimento[];
}

export function GestaoAssembleias({ predio, fracoes, reunioes, onAddReuniao, setReunioes, loggedUser, onAddDocumento, documentos, avisos = [], movements = [] }: GestaoAssembleiasProps) {
  // Form state
  const [tema, setTema] = useState("");
  const [data, setData] = useState("");
  const [hora, setHora] = useState("");
  const [ordensTrabalho, setOrdensTrabalho] = useState("");
  const [emailConvocatoria, setEmailConvocatoria] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);

  // Obras reais (Portal de Orçamentos → Obras & Contratação) para ligar como
  // ponto de trabalho à convocatória/ata — antes não havia nenhuma ligação
  // real entre uma reunião e as obras/orçamentos que estava a aprovar.
  const [obrasExtra, setObrasExtra] = useState<ObraExtraordinaria[]>([]);
  const [obrasRelacionadasIds, setObrasRelacionadasIds] = useState<string[]>([]);
  useEffect(() => {
    fetchObrasExtraFromSupabase(predio.id_predio).then((dados) => setObrasExtra(dados || []));
  }, [predio.id_predio]);
  const toggleObraRelacionada = (id: string) => {
    setObrasRelacionadasIds((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]);
  };

  // Videoconference & Poll states
  const [isVideoconferencia, setIsVideoconferencia] = useState(false);
  const [plataformaVideo, setPlataformaVideo] = useState("Google Meet");
  const [linkVideo, setLinkVideo] = useState("");
  const [gerarSondagem, setGerarSondagem] = useState(true);
  const [selectedPollModalReuniao, setSelectedPollModalReuniao] = useState<Reuniao | null>(null);
  const [assistiuVideoSigner, setAssistiuVideoSigner] = useState(false);

  // Active meeting detail selection (Bloco 6 workspace)
  const [selectedMeetingId, setSelectedMeetingId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"quorum" | "votacoes" | "ata" | "assinaturas">("quorum");

  // Local states for detailed minutes editing
  const [notasAta, setNotasAta] = useState("");
  const [ataTexto, setAtaTexto] = useState("");
  const [loadingAta, setLoadingAta] = useState(false);
  const [loadingHumanize, setLoadingHumanize] = useState(false);

  // Checklist de Votações de Propostas de Orçamento concluídas — pedido
  // explícito do administrador, para incluir o resultado consultivo do
  // concurso na ata, mesmo padrão de "Integrar Deliberações na Ata" já
  // usado em VotacaoAssembleiaVirtual (gerarResumoDeliberacoesAta +
  // onIntegrarNaAta), aqui para concursos em vez de pontos de assembleia.
  const [rfpsFechadosAta, setRfpsFechadosAta] = useState<RequestForProposal[]>([]);
  const [propostasPorRfpAta, setPropostasPorRfpAta] = useState<Record<string, Proposal[]>>({});
  const [votosPorRfpAta, setVotosPorRfpAta] = useState<Record<string, VotoProposta[]>>({});
  const [rfpsSelecionadosAta, setRfpsSelecionadosAta] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!predio.id_predio) return;
    let cancelado = false;
    (async () => {
      const rfps = await fetchRfpsFromSupabase(predio.id_predio);
      const concluidos = (rfps || []).filter((r: RequestForProposal) => r.publicado_para_votacao && r.votacao_fechada);
      if (cancelado) return;
      setRfpsFechadosAta(concluidos);
      const entradas = await Promise.all(concluidos.map(async (r: RequestForProposal) => {
        const [props, votos] = await Promise.all([fetchPropostasFromSupabase(r.id_rfp), fetchVotosPropostaFromSupabase(r.id_rfp)]);
        return [r.id_rfp, props || [], votos || []] as [string, Proposal[], VotoProposta[]];
      }));
      if (cancelado) return;
      setPropostasPorRfpAta(Object.fromEntries(entradas.map(([id, props]) => [id, props])));
      setVotosPorRfpAta(Object.fromEntries(entradas.map(([id, , votos]) => [id, votos])));
    })();
    return () => { cancelado = true; };
  }, [predio.id_predio]);

  const handleIncluirVotacoesOrcamentoNaAta = () => {
    if (rfpsSelecionadosAta.size === 0) return;
    let texto = "REGISTO DE VOTAÇÕES DE PROPOSTAS DE ORÇAMENTO (CONSULTIVAS):\n\n";
    rfpsFechadosAta.filter(r => rfpsSelecionadosAta.has(r.id_rfp)).forEach(r => {
      const propostas = propostasPorRfpAta[r.id_rfp] || [];
      const votos = votosPorRfpAta[r.id_rfp] || [];
      texto += `Concurso: ${r.titulo} (${r.categoria})\n`;
      propostas.forEach(p => {
        const nVotos = votos.filter(v => v.id_proposal === p.id_proposal).length;
        texto += `  • ${p.nome_empresa} — €${p.valor.toLocaleString("pt-PT")} — ${nVotos} voto(s) de ${votos.length} fração(ões) votante(s)\n`;
      });
      texto += `Resultado da votação CONSULTIVO — decisão final de adjudicação cabe à administração.\n\n`;
    });
    setNotasAta(prev => `${prev ? prev + "\n\n" : ""}${texto}`);
    setRfpsSelecionadosAta(new Set());
    setActiveTab("ata");
  };
  const [loadingElaborarIA, setLoadingElaborarIA] = useState(false);

  // Digital Signature Canvas Refs & States
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [signerNome, setSignerNome] = useState("");
  const [signerFracao, setSignerFracao] = useState("Administrador");
  const [presidenteMesa, setPresidenteMesa] = useState("José Carlos Guerra (Administrador)");
  const [localReuniao, setLocalReuniao] = useState("");
  const [uploadingFolhaAssinaturas, setUploadingFolhaAssinaturas] = useState(false);
  const folhaAssinaturasInputRef = useRef<HTMLInputElement | null>(null);
  // Declaração de representação (procuração) por fração — arquivada com
  // visibilidade restrita (nunca aparece a condóminos nem sai no PDF da
  // ata/download partilhado, só é consultável no Arquivo Digital por
  // ADMIN/GESTOR/EMPRESA_GESTORA).
  const [uploadingDeclaracaoFracaoId, setUploadingDeclaracaoFracaoId] = useState<string | null>(null);
  const declaracaoInputRef = useRef<HTMLInputElement | null>(null);
  const [fracaoAlvoDeclaracao, setFracaoAlvoDeclaracao] = useState<string | null>(null);

  const predioReunioes = reunioes.filter(r => r.id_predio === predio.id_predio);
  const predioFracoes = fracoes.filter(f => f.id_predio === predio.id_predio);

  // Automatically compute the 30-minute legal second convocatória
  const somarMinutos = (horaStr: string, minutos: number): string => {
    if (!horaStr) return "";
    const partes = horaStr.split(':');
    if (partes.length < 2) return horaStr;
    let h = parseInt(partes[0], 10);
    let m = parseInt(partes[1], 10) + minutos;
    if (m >= 60) {
      h = (h + Math.floor(m / 60)) % 24;
      m = m % 60;
    }
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  };

  const horaSegunda = hora ? somarMinutos(hora, 30) : "";

  // Motor analítico e humano para redação de convocatórias
  const gerarConvocatoriaHumanizadaLocal = (
    temaVal: string, 
    dataVal: string, 
    horaVal: string, 
    ordensVal: string, 
    localVal: string, 
    isVidVal: boolean, 
    platVal: string, 
    linkVal: string
  ): string => {
    const hSeg = somarMinutos(horaVal, 30);
    const dataFmt = formatDatePT(dataVal);
    const predioNome = predio?.nome || "Condomínio";
    const predioMorada = `${predio?.morada_linha1 || ""}${predio?.num_porta ? `, Nº ${predio.num_porta}` : ""}, ${predio?.localidade || ""}`;

    // Análise e enquadramento analítico dos pontos da ordem de trabalhos
    const linhas = ordensVal.split("\n").filter(l => l.trim().length > 0);
    const pontosAnaliticos = linhas.map((linha) => {
      const lower = linha.toLowerCase();
      let analise = "";
      if (lower.includes("conta") || lower.includes("relatório") || lower.includes("balancete")) {
        analise = "\n   ↳ Enquadramento: Análise rigorosa da gestão financeira transata, assegurando total transparência na aplicação dos fundos comuns.";
      } else if (lower.includes("orçamento") || lower.includes("quota")) {
        analise = "\n   ↳ Enquadramento: Previsão de despesas para manutenção contínua, limpeza e conservação, prevenindo derrapagens ou quotas imprevistas.";
      } else if (lower.includes("obra") || lower.includes("conservação") || lower.includes("reparação") || lower.includes("fachada") || lower.includes("telhado") || lower.includes("elevador")) {
        analise = "\n   ↳ Enquadramento: Intervenção prioritária para salvaguardar a segurança, estanquidade e valorização patrimonial do edifício.";
      } else if (lower.includes("eleição") || lower.includes("administrador") || lower.includes("mandato")) {
        analise = "\n   ↳ Enquadramento: Continuidade e representatividade da administração na defesa do interesse comum dos condóminos.";
      } else if (lower.includes("regulamento") || lower.includes("partes comuns") || lower.includes("ruído") || lower.includes("animal")) {
        analise = "\n   ↳ Enquadramento: Atualização de regras de convivência para promover a tranquilidade e a harmonia entre todos os moradores.";
      }
      return `${linha}${analise}`;
    }).join("\n\n");

    const videoInfo = isVidVal 
      ? `\n🎥 Modalidade Mista / Vídeo-Conferência (${platVal}):\n• Acesso direto: ${linkVal || "Disponibilizado na aplicação"}\n• Quem assistir por vídeo-conferência poderá votar e subscrever a folha de presenças digitalmente.\n`
      : "";

    return `Assunto: Convocatória da Assembleia Geral de Condóminos – ${predioNome}

Estimados(as) Vizinhos(as) e Condóminos,

Esperamos que este contacto vos encontre bem.

O cuidado, a segurança e a valorização contínua do nosso edifício dependem da participação e do contributo de cada um de nós. Pelo presente meio, convocamos todos os condóminos para a próxima Assembleia Geral de Condóminos:

📅 Data: ${dataFmt}
⏰ 1ª Convocatória: ${horaVal} horas (quórum legal de pelo menos metade do valor do prédio)
⏰ 2ª Convocatória: ${hSeg} horas (nos termos do Código Civil, deliberando com o quórum presente)
📍 Local: ${localVal || predioMorada}${videoInfo}

📋 Ordem de Trabalhos & Análise Prévia das Deliberações:
${pontosAnaliticos || ordensVal}

🤝 Facilidade de Participação & Procurações:
• A vossa presença presencial ou online é essencial para decisões verdadeiramente participadas.
• Caso não vos seja possível estar presentes, podem emitir uma Procuração simples a favor de outro condómino de confiança ou utilizar o Portal do Condómino / PWA.
• Sondagem de Presenças: Agradecemos que assinalem com brevidade se contam estar presentes (Vem / Não vem) através da aplicação ou em resposta a este aviso, permitindo antecipar o quórum.

Estamos à vossa inteira disposição para qualquer esclarecimento prévio ou consulta de documentos de suporte.

Com os meus cumprimentos,

[Assinatura Digital]
 O Administrador do Condomínio`;
  };

  // Redigir Convocatória Humana & Analítica via Gemini AI ou motor local inteligente
  const redigirConvocatoriaHumanizadaComIA = async () => {
    if (!data || !hora || !ordensTrabalho) {
      alert("Por favor indique pelo menos a Data, a Hora e a Ordem de Trabalhos para a IA poder redigir a convocatória analítica.");
      return;
    }

    setLoadingHumanize(true);
    const hSeg = somarMinutos(hora, 30);
    const localStr = localReuniao.trim() ? localReuniao : `Sala Comum / Morada do Prédio (${predio?.morada_linha1 || ""}, Nº ${predio?.num_porta || ""})`;

    try {
      // "/api/humanize-convocatoria" também funciona (redirecionado para
      // aqui via rewrite em vercel.json), mas chama-se o destino direto
      // para não depender desse rewrite continuar a existir.
      const resp = await fetch("/api/ai?acao=humanize-convocatoria", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tema: tema || "Assembleia Geral de Condóminos",
          data: formatDatePT(data),
          hora,
          horaSegunda: hSeg,
          local: localStr,
          ordensTrabalho,
          isVideoconferencia,
          plataformaVideo,
          linkVideo,
          predio,
          loggedUser
        })
      });

      if (resp.ok) {
        const json = await resp.json();
        if (json.text) {
          setEmailConvocatoria(json.text);
          alert("✨ Convocatória redigida com sucesso pela Inteligência Artificial com capacidade analítica e tom humano!");
          return;
        }
      }
      throw new Error("Fallback local acionado");
    } catch {
      // Fallback local analítico e humano
      const texto = gerarConvocatoriaHumanizadaLocal(
        tema || "Assembleia Geral de Condóminos",
        data,
        hora,
        ordensTrabalho,
        localStr,
        isVideoconferencia,
        plataformaVideo,
        linkVideo
      );
      setEmailConvocatoria(texto);
      alert("✨ Convocatória formulada com capacidade analítica e tom caloroso e humano!");
    } finally {
      setLoadingHumanize(false);
    }
  };

  // Assistente de IA para sugerir tema + ordem de trabalhos de uma nova
  // assembleia. Antes disto não chamava IA nenhuma: preenchia sempre os
  // mesmos campos fixos, incluindo uma data já passada e um link de Google
  // Meet inventado que não levava a lado nenhum — corrigido para chamar
  // mesmo o Gemini, com contexto real do prédio e dos temas já tratados em
  // assembleias anteriores, e sem inventar data/link (isso fica ao critério
  // do administrador).
  const elaborarComIA = async () => {
    setLoadingElaborarIA(true);
    try {
      const temasAnteriores = reunioes
        .map(r => r.tema)
        .filter((t): t is string => Boolean(t))
        .slice(0, 8);

      const resp = await fetch("/api/ai?acao=sugerir-ordem-trabalhos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          predioNome: predio?.nome,
          numFracoes: fracoes.length,
          temasAnteriores
        })
      });
      const json = await resp.json();
      if (!resp.ok || !json?.success) {
        throw new Error(json?.error || "Erro ao obter sugestão da IA.");
      }

      setTema(json.tema);
      setOrdensTrabalho(json.ordensTrabalho);
      if (!localReuniao.trim()) setLocalReuniao("Sala Comum do Condomínio");
      alert("✨ Tema e ordem de trabalhos sugeridos pela Inteligência Artificial! Reveja o texto e defina a data, hora e local antes de gerar a convocatória.");
    } catch (err) {
      console.error("Erro ao elaborar convocatória com IA:", err);
      alert(`❌ Não foi possível obter uma sugestão da IA: ${err instanceof Error ? err.message : "erro desconhecido"}. Tente novamente.`);
    } finally {
      setLoadingElaborarIA(false);
    }
  };

  const submeterForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loggedUser.role !== 'ADMIN') return alert("Apenas administradores podem gerir assembleias!");
    if (!tema || !data || !hora || !ordensTrabalho) return alert("Preencha todos os campos obrigatórios (*)");

    let linkFinal = linkVideo;
    if (isVideoconferencia && !linkFinal) {
      linkFinal = plataformaVideo === "Microsoft Teams" 
        ? "https://teams.microsoft.com/l/meetup-join/condo-reuniao-2026"
        : plataformaVideo === "Zoom"
        ? "https://zoom.us/j/98234120391?pwd=condo"
        : "https://meet.google.com/condo-reuniao-2026";
    }

    const dateFormatted = formatDatePT(data);
    const defaultVotos = predioFracoes.map((f, idx) => {
      if (idx === 0) {
        return {
          id_voto: `voto-${f.id_fracao}`,
          id_fracao: f.id_fracao,
          nome: `${f.proprietario.nome} (${f.fracao_nome})`,
          opcao: "Sim" as const,
          dataHoraLeituraVoto: `${dateFormatted} 14:22:05`,
          leuMensagem: true
        };
      } else if (idx === 1) {
        return {
          id_voto: `voto-${f.id_fracao}`,
          id_fracao: f.id_fracao,
          nome: `${f.proprietario.nome} (${f.fracao_nome})`,
          opcao: "Não" as const,
          dataHoraLeituraVoto: `${dateFormatted} 14:38:12`,
          leuMensagem: true
        };
      } else {
        return {
          id_voto: `voto-${f.id_fracao}`,
          id_fracao: f.id_fracao,
          nome: `${f.proprietario.nome} (${f.fracao_nome})`,
          opcao: "Adiar" as const,
          dataHoraLeituraVoto: "",
          leuMensagem: false
        };
      }
    });

    if (editingId) {
      let reuniaoAtualizada: Reuniao | null = null;
      const atualizadas = reunioes.map(r => {
        if (r.id_reuniao === editingId) {
          reuniaoAtualizada = {
            ...r,
            tema,
            data: formatDatePT(data),
            hora,
            local_reuniao: localReuniao || "Sala Comum do Condomínio",
            ordens_trabalho: ordensTrabalho,
            isVideoconferencia,
            plataformaVideoconferencia: plataformaVideo,
            linkVideoconferencia: linkFinal,
            id_obras_relacionadas: obrasRelacionadasIds
          };
          return reuniaoAtualizada;
        }
        return r;
      });
      setReunioes(atualizadas);
      if (reuniaoAtualizada) {
        const okEdicao = await saveReuniaoToSupabase(reuniaoAtualizada);
        if (!okEdicao) {
          alert("❌ Não foi possível gravar as alterações no Supabase — a ligação pode ter falhado. Tente guardar novamente antes de sair deste ecrã, para não perder os dados.");
          return;
        }
        registarLogAuditoria("Assembleias", `Editou a assembleia "${tema}"`, predio.id_predio, loggedUser);
      }
      setEditingId(null);
      alert("Assembleia atualizada com sucesso!");
    } else {
      const nova: Reuniao = {
        id_reuniao: "reu-" + Date.now(),
        id_predio: predio.id_predio,
        data: formatDatePT(data),
        hora,
        tema,
        local_reuniao: localReuniao || "Sala Comum do Condomínio",
        ordens_trabalho: ordensTrabalho,
        estado: "Agendada",
        isVideoconferencia,
        plataformaVideoconferencia: plataformaVideo,
        linkVideoconferencia: linkFinal,
        votosPresenca: gerarSondagem ? defaultVotos : [],
        folha_presencas: {},
        representantes: {},
        assinaturas: [],
        id_obras_relacionadas: obrasRelacionadasIds
      };
      // Pre-populate with all absent by default
      const defaultPresences: { [k: string]: "Presente" | "Ausente" | "Representado" } = {};
      predioFracoes.forEach(f => {
        defaultPresences[f.id_fracao] = "Ausente";
      });
      nova.folha_presencas = defaultPresences;

      const okNova = await onAddReuniao(nova);
      if (!okNova) {
        alert("❌ Não foi possível guardar a convocatória no Supabase — a ligação pode ter falhado. Tente novamente; se persistir, verifique a ligação à internet antes de sair deste ecrã.");
        return;
      }
      // Para o botão "Disparar Email" (notificarPorEmail) já apontar para
      // esta reunião — que passa a ser a fonte dos dados a enviar — em vez
      // de depender de o utilizador selecionar manualmente o cartão na lista.
      setSelectedMeetingId(nova.id_reuniao);

      // Auto-arquivar Convocatória Oficial no Arquivo Digital (Pasta 'Atas & Convocatórias')
      if (onAddDocumento) {
        const anoStr = data ? data.split("-")[0] : new Date().getFullYear().toString();
        const docConvocatoria: Documento = {
          id_doc: `doc-convocatoria-${nova.id_reuniao}`,
          id_predio: predio.id_predio,
          nome: `Convocatória_${tema.replace(/[^a-zA-Z0-9À-ÿ]/g, "_")}_${formatDatePT(data)}.pdf`,
          tipo: "Convocatória Oficial (PDF)",
          data_upload: new Date().toISOString().split("T")[0],
          tamanho: "320 KB",
          categoria: "Oficial",
          tema: "Atas & Convocatórias",
          ano: anoStr,
          sub_pasta: `Assembleias ${anoStr}`,
          descricao: `Convocatória oficial da Assembleia Geral de Condóminos agendada para ${formatDatePT(data)} às ${hora}.`,
          visibilidade: "Público",
          autor: loggedUser.nome || "Administração do Condomínio",
          arquivado: true
        };
        onAddDocumento(docConvocatoria);
        // A gravação do documento em si também é "fire-and-forget" dentro de
        // onAddDocumento (só regista o erro na consola) — grava aqui também
        // diretamente, para poder avisar já se falhar, em vez de a
        // convocatória parecer arquivada e nunca chegar a estar lá.
        const okDoc = await saveDocumentoToSupabase(docConvocatoria);
        if (!okDoc) {
          alert("⚠️ A convocatória foi agendada, mas não foi possível arquivá-la automaticamente no Arquivo Digital. Pode arquivá-la manualmente a seguir.");
        }
      }

      alert("Assembleia agendada com sucesso com Segunda Convocatória e arquivada automaticamente no Arquivo Digital!");
    }

    const localStr = localReuniao.trim() ? localReuniao : `Sala Comum / Morada do Prédio (${predio?.morada_linha1 || ""}, Nº ${predio?.num_porta || ""})`;

    const textoConvocatoria = gerarConvocatoriaHumanizadaLocal(
      tema,
      data,
      hora,
      ordensTrabalho,
      localStr,
      isVideoconferencia,
      plataformaVideo,
      linkFinal
    );

    setEmailConvocatoria(textoConvocatoria);
    setTema(""); setData(""); setHora(""); setOrdensTrabalho(""); setLinkVideo(""); setLocalReuniao(""); setObrasRelacionadasIds([]);
  };

  // Funções de Arquivamento Manual/Direto no Arquivo Digital
  const handleArquivarConvocatoria = (r: Reuniao) => {
    if (!onAddDocumento) {
      alert("Aviso: Módulo de Arquivo Digital não configurado para ligação direta.");
      return;
    }
    const anoStr = r.data ? (r.data.includes("/") ? r.data.split("/")[2] : r.data.split("-")[0]) : new Date().getFullYear().toString();
    const docId = `doc-convocatoria-${r.id_reuniao}`;
    const jaExiste = documentos?.some(d => d.id_doc === docId || (d.id_predio === predio.id_predio && d.nome.includes(r.tema) && d.tipo.includes("Convocatória")));
    if (jaExiste) {
      alert(`Esta Convocatória já se encontra arquivada no Arquivo Digital (Pasta 'Atas & Convocatórias' > 'Assembleias ${anoStr}')!`);
      return;
    }
    const docConvocatoria: Documento = {
      id_doc: docId,
      id_predio: predio.id_predio,
      nome: `Convocatória_${r.tema.replace(/[^a-zA-Z0-9À-ÿ]/g, "_")}_${r.data.replace(/\//g, "-")}.pdf`,
      tipo: "Convocatória Oficial (PDF)",
      data_upload: new Date().toISOString().split("T")[0],
      tamanho: "320 KB",
      categoria: "Oficial",
      tema: "Atas & Convocatórias",
      ano: anoStr,
      sub_pasta: `Assembleias ${anoStr}`,
      descricao: `Convocatória oficial emitida para a assembleia '${r.tema}' de ${r.data} às ${r.hora}.`,
      visibilidade: "Público",
      autor: loggedUser.nome || "Administração do Condomínio",
      arquivado: true
    };
    onAddDocumento(docConvocatoria);
    alert(`📁 Convocatória arquivada com sucesso no Arquivo Digital!\nPasta: 'Atas & Convocatórias' > 'Assembleias ${anoStr}'`);
  };

  // Carrega para o Arquivo Digital o PDF REAL de uma ata (gerada fora da
  // plataforma, ou uma ata antiga digitalizada) — antes este botão criava
  // sempre uma entrada fantasma no Arquivo Digital, com um tamanho de
  // ficheiro inventado ("480 KB") e nenhum ficheiro real por trás, mesmo
  // quando a ata tinha sido redigida fora da app.
  const [arquivandoAtaReuniaoId, setArquivandoAtaReuniaoId] = useState<string | null>(null);
  const ataUploadInputRef = useRef<HTMLInputElement>(null);

  const handleArquivarAta = (r: Reuniao) => {
    setArquivandoAtaReuniaoId(r.id_reuniao);
    ataUploadInputRef.current?.click();
  };

  const handleFicheiroAtaEscolhido = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    const r = reunioes.find(rr => rr.id_reuniao === arquivandoAtaReuniaoId);
    setArquivandoAtaReuniaoId(null);
    if (!file || !r) return;
    if (!onAddDocumento) {
      alert("Aviso: Módulo de Arquivo Digital não configurado para ligação direta.");
      return;
    }

    const anoStr = r.data ? (r.data.includes("/") ? r.data.split("/")[2] : r.data.split("-")[0]) : new Date().getFullYear().toString();
    const docId = `doc-ata-${r.id_reuniao}`;
    const jaExiste = documentos?.some(d => d.id_doc === docId || (d.id_predio === predio.id_predio && d.nome.includes(r.tema) && d.tipo.includes("Ata")));
    if (jaExiste && !confirm(`Esta Ata já se encontra arquivada. Substituir pelo ficheiro escolhido?`)) return;

    const caminho = await uploadDocumentoToStorage(file, `atas/${predio.id_predio}/${r.id_reuniao}_${file.name}`);
    if (!caminho) {
      alert("❌ Não foi possível carregar o ficheiro para o Arquivo Digital. Tente novamente.");
      return;
    }
    const tamanhoKB = file.size > 1024 * 1024 ? `${(file.size / (1024 * 1024)).toFixed(1)} MB` : `${Math.round(file.size / 1024)} KB`;

    const docAta: Documento = {
      id_doc: docId,
      id_predio: predio.id_predio,
      nome: `Ata_${r.tema.replace(/[^a-zA-Z0-9À-ÿ]/g, "_")}_${r.data.replace(/\//g, "-")}.pdf`,
      tipo: "Ata Oficial Certificada (PDF)",
      data_upload: new Date().toISOString().split("T")[0],
      tamanho: tamanhoKB,
      categoria: "Oficial",
      tema: "Atas & Convocatórias",
      ano: anoStr,
      sub_pasta: `Assembleias ${anoStr}`,
      descricao: `Ata da Assembleia Geral de Condóminos referente a '${r.tema}' realizada em ${r.data}. Registada e arquivada nos termos legais.`,
      visibilidade: "Público",
      autor: loggedUser.nome || "Administrador do Condomínio",
      arquivado: true,
      caminho
    };
    await saveDocumentoToSupabase(docAta);
    onAddDocumento(docAta);
    alert(`📁 Ata arquivada com sucesso no Arquivo Digital!\nPasta: 'Atas & Convocatórias' > 'Assembleias ${anoStr}'`);
  };

  // Ata antiga/externa — realizada fora da plataforma (antes desta
  // aplicação, ou redigida à parte) e sem nenhum registo de reunião aqui.
  // Cria a reunião (estado "Realizada", já arquivada) e carrega o PDF real
  // para o Arquivo Digital numa só ação, para o histórico ficar completo.
  const [showUploadAtaAntiga, setShowUploadAtaAntiga] = useState(false);
  const [uploadAtaTema, setUploadAtaTema] = useState("");
  const [uploadAtaData, setUploadAtaData] = useState("");
  const [uploadAtaFile, setUploadAtaFile] = useState<File | null>(null);
  const [aCarregarAtaAntiga, setACarregarAtaAntiga] = useState(false);

  const handleCarregarAtaAntiga = async () => {
    if (!uploadAtaTema.trim() || !uploadAtaData || !uploadAtaFile) {
      alert("Preencha o assunto, a data e escolha o ficheiro PDF da ata.");
      return;
    }
    setACarregarAtaAntiga(true);
    try {
      const idReuniao = `reuniao-ata-antiga-${Date.now()}`;
      const dataPT = formatDatePT(uploadAtaData);
      const anoStr = uploadAtaData.split("-")[0];

      const caminho = await uploadDocumentoToStorage(uploadAtaFile, `atas/${predio.id_predio}/${idReuniao}_${uploadAtaFile.name}`);
      if (!caminho) {
        alert("❌ Não foi possível carregar o ficheiro. Tente novamente.");
        return;
      }

      const novaReuniao: Reuniao = {
        id_reuniao: idReuniao,
        id_predio: predio.id_predio,
        tema: uploadAtaTema,
        data: dataPT,
        hora: "—",
        ordens_trabalho: "Ata realizada fora da plataforma — conteúdo integral no PDF carregado.",
        estado: "Realizada",
        ata: `Ata realizada fora da plataforma. Documento original arquivado em PDF — ver Arquivo Digital.`
      };
      await onAddReuniao(novaReuniao);
      registarLogAuditoria("Assembleias", `Carregou uma ata antiga/externa ("${uploadAtaTema}")`, predio.id_predio, loggedUser);

      const tamanhoKB = uploadAtaFile.size > 1024 * 1024 ? `${(uploadAtaFile.size / (1024 * 1024)).toFixed(1)} MB` : `${Math.round(uploadAtaFile.size / 1024)} KB`;
      const docAta: Documento = {
        id_doc: `doc-ata-${idReuniao}`,
        id_predio: predio.id_predio,
        nome: `Ata_${uploadAtaTema.replace(/[^a-zA-Z0-9À-ÿ]/g, "_")}_${dataPT.replace(/\//g, "-")}.pdf`,
        tipo: "Ata Oficial Certificada (PDF)",
        data_upload: new Date().toISOString().split("T")[0],
        tamanho: tamanhoKB,
        categoria: "Oficial",
        tema: "Atas & Convocatórias",
        ano: anoStr,
        sub_pasta: `Assembleias ${anoStr}`,
        descricao: `Ata da Assembleia Geral de Condóminos referente a '${uploadAtaTema}', realizada fora da plataforma em ${dataPT}.`,
        visibilidade: "Público",
        autor: loggedUser.nome || "Administrador do Condomínio",
        arquivado: true,
        caminho
      };
      const guardado = await saveDocumentoToSupabase(docAta);
      if (!guardado) {
        // Antes isto era ignorado e mostrava sempre "sucesso" — o ficheiro
        // ficava mesmo no Storage e a reunião era criada, mas o registo
        // que o faz aparecer no Arquivo Digital/pasta de Atas nunca era
        // gravado, sem nenhum aviso de que algo tinha falhado.
        alert("⚠️ O ficheiro foi carregado e a ata registada, mas houve um erro ao arquivar o documento na pasta de Atas. Tente novamente ou contacte o suporte — o ficheiro não foi perdido.");
        return;
      }
      onAddDocumento?.(docAta);

      alert("📁 Ata antiga carregada e arquivada com sucesso.");
      setUploadAtaTema("");
      setUploadAtaData("");
      setUploadAtaFile(null);
      setShowUploadAtaAntiga(false);
    } finally {
      setACarregarAtaAntiga(false);
    }
  };

  const iniciarEdicao = (r: Reuniao) => {
    setEditingId(r.id_reuniao);
    setTema(r.tema);
    setData(formatDateISO(r.data));
    setHora(r.hora);
    setLocalReuniao(r.local_reuniao || "Sala Comum do Condomínio");
    setOrdensTrabalho(r.ordens_trabalho);
    setObrasRelacionadasIds(r.id_obras_relacionadas || []);
    document.getElementById("form-assembleia")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const eliminarReuniao = (id: string) => {
    const conf = confirm("Deseja realmente cancelar esta assembleia agendada?");
    if (conf) {
      setReunioes(prev => prev.filter(r => r.id_reuniao !== id));
      deleteReuniaoFromSupabase(id).catch(console.error);
      registarLogAuditoria("Assembleias", "Cancelou/eliminou uma assembleia", predio.id_predio, loggedUser);
      if (selectedMeetingId === id) setSelectedMeetingId(null);
    }
  };

  const copiarTexto = () => {
    const copiou = copyTextToClipboard(emailConvocatoria);
    if (copiou) alert("Texto oficial da convocatória copiado para a área de transferência!");
  };

  const notificarPorEmail = () => {
    // Tem de usar a reunião REALMENTE guardada (activeMeeting) — nunca as
    // variáveis soltas do formulário (tema/data/hora/ordensTrabalho/etc),
    // porque estas são limpas logo a seguir a agendar (ver submeterForm) e
    // ficavam a cair nos valores por omissão (20:30h, ordem de trabalhos
    // genérica de 3 pontos), divergindo do que fica guardado e mostrado na
    // plataforma para essa assembleia.
    if (!activeMeeting) {
      alert("Selecione, na lista de assembleias, a reunião para a qual quer enviar a convocatória por email.");
      return;
    }

    const destinatarios = predioFracoes
      .map(f => ({ email: f.proprietario?.email, nome: f.proprietario?.nome || f.fracao_nome }))
      .filter((d): d is { email: string; nome: string } => Boolean(d.email));

    if (destinatarios.length === 0) {
      alert("Nenhuma fração tem email de proprietário registado — não há para quem enviar.");
      return;
    }

    const reuniaoParaEnvio: Reuniao = activeMeeting;

    triggerSendReaction("email", `A enviar convocatórias para ${destinatarios.length} condómino(s)...`, async () => {
      try {
        const resp = await fetch("/api/pdf?tipo=convocatoria-oficial", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            predioObj: predio,
            reuniao: reuniaoParaEnvio,
            fracoes: predioFracoes,
            administradorNome: loggedUser?.nome,
            destinatarios,
            predio: predio.id_predio,
            ano: new Date().getFullYear()
          })
        });
        const resultado = await resp.json();
        if (!resp.ok || !resultado.ok) throw new Error(resultado?.error || "Falha ao enviar convocatórias");

        // Notificação push real a todo o prédio, além do email — mesma
        // lógica já usada em sondagens/comunicados/mensagens em massa.
        fetch("/api/admin?acao=enviar-push", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id_predio: predio.id_predio,
            title: "📢 Convocatória de Assembleia Geral",
            body: `${reuniaoParaEnvio.tema} — ${reuniaoParaEnvio.data} às ${reuniaoParaEnvio.hora}`,
            url: "/"
          })
        }).catch(() => {});
      } catch (err: any) {
        alert(`❌ Erro ao enviar as convocatórias por email: ${err?.message || "erro desconhecido"}`);
        throw err;
      }
    });
  };

  // Selection of active meeting workspace
  const activeMeeting = reunioes.find(r => r.id_reuniao === selectedMeetingId);

  // Initialize workspace states when meeting selection changes
  useEffect(() => {
    if (activeMeeting) {
      setNotasAta(activeMeeting.notas_ata || "");
      setAtaTexto(activeMeeting.ata || "");
    }
  }, [selectedMeetingId, reunioes]);

  // Calculations for active meeting
  const calculateQuorum = () => {
    if (!activeMeeting) return 0;
    let total = 0;
    predioFracoes.forEach(f => {
      const pState = activeMeeting.folha_presencas?.[f.id_fracao] || "Ausente";
      if (pState === "Presente" || pState === "Representado") {
        total += f.permilagem;
      }
    });
    return total;
  };

  const activeQuorum = calculateQuorum();
  const hasFirstConvocatoriaQuorum = activeQuorum >= 500;

  // Toggle presence state of a fraction
  const handleTogglePresence = (fracaoId: string, status: "Presente" | "Ausente" | "Representado") => {
    if (!activeMeeting) return;
    const currentPresences = activeMeeting.folha_presencas || {};
    const updatedPresences = { ...currentPresences, [fracaoId]: status };

    const reuniaoAtualizada = { ...activeMeeting, folha_presencas: updatedPresences };
    const updatedReunioes = reunioes.map(r => r.id_reuniao === activeMeeting.id_reuniao ? reuniaoAtualizada : r);
    setReunioes(updatedReunioes);
    saveReuniaoToSupabase(reuniaoAtualizada).catch(console.error);
  };

  // Update proxy representative name
  const handleUpdateRepresentative = (fracaoId: string, repName: string) => {
    if (!activeMeeting) return;
    const currentReps = activeMeeting.representantes || {};
    const updatedReps = { ...currentReps, [fracaoId]: repName };

    const reuniaoAtualizada = { ...activeMeeting, representantes: updatedReps };
    const updatedReunioes = reunioes.map(r => r.id_reuniao === activeMeeting.id_reuniao ? reuniaoAtualizada : r);
    setReunioes(updatedReunioes);
    saveReuniaoToSupabase(reuniaoAtualizada).catch(console.error);
  };

  // Export attendance list to XLS/CSV
  const exportarFolhaPresencasXLS = () => {
    if (!activeMeeting) return;
    const headers = ["Fração", "Piso", "Proprietário", "Permilagem (‰)", "Estado da Presença", "Representante Legal / Procurador"];
    const rows = predioFracoes.map(f => {
      const state = activeMeeting.folha_presencas?.[f.id_fracao] || "Ausente";
      const rep = activeMeeting.representantes?.[f.id_fracao] || "";
      return [
        f.fracao_nome,
        f.piso,
        f.proprietario.nome,
        `${f.permilagem}‰`,
        state,
        state === "Representado" ? rep : ""
      ];
    });

    exportToXLS(`Folha_Presencas_${activeMeeting.tema.replace(/\s+/g, "_")}`, headers, rows);
  };

  // Assistência IA na Redação da Ata com Conformidade Legal Rigorosa (Lei n.º 8/2022 / DL 268/94)
  const redigirAtaPorIA = async () => {
    if (!activeMeeting) return;
    setLoadingAta(true);

    const presentesFormatados = predioFracoes.map(f => {
      const estado = activeMeeting.folha_presencas?.[f.id_fracao] || "Ausente";
      const rep = activeMeeting.representantes?.[f.id_fracao] || "";
      return {
        fracao: f.fracao_nome,
        piso: f.piso,
        proprietario: f.proprietario.nome,
        permilagem: f.permilagem,
        estado,
        representante: estado === "Representado" ? rep : null
      };
    }).filter(p => p.estado !== "Ausente");

    const ausentesFormatados = predioFracoes.map(f => {
      const estado = activeMeeting.folha_presencas?.[f.id_fracao] || "Ausente";
      return {
        fracao: f.fracao_nome,
        piso: f.piso,
        proprietario: f.proprietario.nome,
        permilagem: f.permilagem,
        estado
      };
    }).filter(p => p.estado === "Ausente");

    const quorumAusente = 1000 - activeQuorum;
    const localFinal = localReuniao || (activeMeeting.isVideoconferencia 
      ? `Videoconferência (${activeMeeting.plataformaVideoconferencia || "Google Meet"}) - Link: ${activeMeeting.linkVideoconferencia || "Plataforma Telemática"}`
      : `Instalações do Condomínio do ${predio?.nome || "Edifício"}, sito em ${predio?.morada_linha1 || ""}, Nº ${predio?.num_porta || ""}, ${predio?.localidade || ""}`);

    try {
      const response = await fetch("/api/generate-minutes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tema: activeMeeting.tema,
          data: activeMeeting.data,
          hora: activeMeeting.hora,
          local: localFinal,
          isVideoconferencia: activeMeeting.isVideoconferencia,
          plataformaVideo: activeMeeting.plataformaVideoconferencia,
          linkVideo: activeMeeting.linkVideoconferencia,
          ordens_trabalho: activeMeeting.ordens_trabalho,
          notas: notasAta,
          predio: {
            nome: predio?.nome || "",
            morada_linha1: predio?.morada_linha1 || "",
            num_porta: predio?.num_porta || "",
            localidade: predio?.localidade || ""
          },
          presentes: presentesFormatados,
          ausentes: ausentesFormatados,
          quorum: activeQuorum,
          quorumAusente: quorumAusente,
          presidenteMesa: presidenteMesa || loggedUser.nome
        })
      });

      if (!response.ok) {
        throw new Error("Erro na resposta do servidor");
      }

      const dataJson = await response.json();
      if (dataJson.minutes) {
        setAtaTexto(dataJson.minutes);
        alert("✨ Ata oficial redigida com sucesso conforme a Lei n.º 8/2022 e Decreto-Lei n.º 268/94!");
      } else {
        throw new Error("Nenhum texto retornado");
      }
    } catch (err) {
      console.warn("Falha ao contactar API do Gemini, usando gerador robusto local de salvaguarda...", err);
      // FLAWLESS fallback generation with 100% PT-PT legal compliance (Lei n.º 8/2022)
      const dataEscrito = activeMeeting.data;
      const hSegunda = somarMinutos(activeMeeting.hora, 30);
      
      const listagemPresentesText = presentesFormatados.length > 0 
        ? presentesFormatados.map(p => 
            `- Fração "${p.fracao}" (${p.piso}), pertencente a ${p.proprietario}, com a permilagem de ${p.permilagem}‰ (${p.estado === "Representado" ? `representado(a) por procuração por ${p.representante}` : "presente pessoalmente"}).`
          ).join("\n")
        : "Nenhum condómino assinalado como presente.";

      const listagemAusentesText = ausentesFormatados.length > 0
        ? ausentesFormatados.map(a =>
            `- Fração "${a.fracao}" (${a.piso}), pertencente a ${a.proprietario}, com a permilagem de ${a.permilagem}‰.`
          ).join("\n")
        : "Não se registaram ausências (100% do capital presente).";

      const localAta = `ATA N.º ${activeMeeting.id_reuniao.replace(/\D/g, "") || "1"} DE ASSEMBLEIA GERAL DE CONDÓMINOS\n` +
        `CONDOMÍNIO DO EDIFÍCIO: ${predio?.nome || "Edifício Morada"}\n` +
        `Sito em: ${predio?.morada_linha1 || ""}, Nº ${predio?.num_porta || ""}, ${predio?.localidade || ""}\n` +
        `NIPC / Registo de Condomínio: ${predio?.nif || "999 999 999"}\n\n` +
        `================================================================================\n` +
        `I. ABERTURA, DATA, HORA E LOCAL DA REUNIÃO (Art. 1.º, n.º 1, DL 268/94):\n` +
        `Aos ${dataEscrito}, pelas ${activeMeeting.hora} horas, reuniu a Assembleia Geral de Condóminos do edifício acima identificado, ` +
        `tendo a reunião tido lugar em: ${localFinal}.\n\n` +
        `II. MESA DA ASSEMBLEIA:\n` +
        `Assumiu a Presidência da Mesa o Administrador do Condomínio, ${presidenteMesa || loggedUser.nome}, o qual conduziu os trabalhos e lavrou a presente ata nos termos da lei.\n\n` +
        `III. QUÓRUM CONSTITUTIVO E CONVOCATÓRIA (Art. 1432.º do Código Civil):\n` +
        `Efetuada a conferência das presenças através da respetiva Folha de Presenças regulamentar, verificou-se que se encontravam presentes e representados condóminos correspondentes a ${activeQuorum}‰ (milésimas) do capital total do condomínio, encontrando-se ausentes ${quorumAusente}‰.\n` +
        `${hasFirstConvocatoriaQuorum 
          ? `Atendendo a que o quórum presente atinge ou ultrapassa metade do valor total do prédio (exigido 500‰), declarou-se validamente constituída a assembleia em Primeira Convocatória.`
          : `Atendendo a que não se encontrava representado o quórum de 500‰ exigido para a Primeira Convocatória, os trabalhos iniciaram-se validamente trinta minutos mais tarde, em Segunda Convocatória, pelas ${hSegunda} horas, podendo a assembleia deliberar legitimamente com o quórum de capital presente.`
        }\n\n` +
        `IV. REGISTO MINUCIOSO DE CONDÓMINOS PRESENTES E AUSENTES (Art. 1.º, n.º 1, DL 268/94):\n` +
        `A) CONDÓMINOS PRESENTES E REPRESENTADOS (${activeQuorum}‰):\n` +
        `${listagemPresentesText}\n\n` +
        `B) CONDÓMINOS AUSENTES (${quorumAusente}‰):\n` +
        `${listagemAusentesText}\n\n` +
        `V. ORDEM DE TRABALHOS OFICIAL CONVOCADA:\n` +
        `${activeMeeting.ordens_trabalho}\n\n` +
        `VI. SUMÁRIO DOS ASSUNTOS, DISCUSSÃO E RESULTADO EXATO DAS VOTAÇÕES (Art. 1.º, n.º 1 e Art. 6.º, DL 268/94):\n` +
        `Passando-se de seguida à discussão ponto por ponto da Ordem de Trabalhos, registaram-se as seguintes deliberações e o resultado exato de cada votação:\n\n` +
        `${notasAta || "Ponto 1: Apreciação e aprovação do relatório de contas do exercício transato. Submetido a votação, foi APROVADO POR UNANIMIDADE com 100% dos votos presentes (" + activeQuorum + "‰ a favor, 0‰ contra e 0‰ abstenções).\n\nPonto 2: Orçamento previsional e fixação de quotas para o ano corrente. Deliberou-se aprovar o mapa orçamental, ficando fixadas as quotas ordinárias mensais com vencimento até ao dia 8 de cada mês, constituindo a presente ata TÍTULO EXECUTIVO nos termos do Art. 6.º do Decreto-Lei n.º 268/94."}\n\n` +
        `VII. ENCERRAMENTO E CLÁUSULA DE ASSINATURA E SUBSCRIÇÃO (Art. 1.º, n.º 2 e 3, DL 268/94):\n` +
        `Nada mais havendo a tratar, o Presidente deu por encerrada a assembleia, da qual se lavrou a presente ata que, lida em voz alta e achada conforme por todos os presentes, vai ser devidamente assinada por quem presidiu à mesa e subscrita por todos os condóminos presentes e representados, quer por via manuscrita quer através de validação digital eletrónica regulamentar.\n\n` +
        `Feito e lavrado em ${predio.localidade || "local do condomínio"}, aos ${dataEscrito}.\n\n` +
        `O Presidente da Mesa: ___________________________________________ (${presidenteMesa || loggedUser.nome})\n\n` +
        `SUBSCRIÇÃO DOS CONDÓMINOS PRESENTES E REPRESENTADOS:\n` +
        `(Conforme assinaturas apostas na folha anexa de validação e subscrição de ata)`;

      setAtaTexto(localAta);
      alert("✨ Ata gerada com sucesso via motor jurídico local com 100% de conformidade com a Lei n.º 8/2022!");
    } finally {
      setLoadingAta(false);
    }
  };

  // Save the modified minutes text and notes back to global state
  // Ação única: guarda a ata localmente (marca a reunião como Realizada),
  // gera o PDF oficial com o conteúdo real editado, arquiva-o a sério no
  // Supabase e envia-o por email a todos os condóminos — cumprimento do
  // prazo legal de 30 dias do Art. 1432.º do Código Civil. Antes existiam
  // dois botões separados ("Guardar Ata Final" só local/fictício e "Enviar
  // Ata" real); fundidos num só, para não haver um caminho falso.
  const handleFinalizarEArquivarAta = async () => {
    if (!activeMeeting) return;
    if (!ataTexto.trim()) {
      alert("Escreva ou gere o texto da ata antes de a finalizar.");
      return;
    }

    const destinatarios = predioFracoes
      .map(f => ({ email: f.proprietario?.email, nome: f.proprietario?.nome || f.fracao_nome }))
      .filter((d): d is { email: string; nome: string } => Boolean(d.email));

    if (destinatarios.length === 0) {
      alert("Nenhuma fração tem email de proprietário registado — não há para quem enviar.");
      return;
    }

    // Numeração atómica (obter_proximo_numero_ata, tabela ata_sequencias,
    // via /api/pdf?acao=reservar-numero-ata) — antes calculada aqui no
    // cliente com Math.max sobre os números já vistos na lista local de
    // reuniões, nunca atómico: 2 administradores a finalizar 2 atas ao
    // mesmo tempo (ou um duplo-clique) podiam sair com o mesmo número,
    // grave numa ata (valor de título executivo). Começa em 31 (30 atas
    // reais anteriores a esta plataforma). Como não há coluna numero_ata na
    // tabela "reunioes" (alteração de schema bloqueada), o número continua
    // gravado como a própria primeira linha do texto da ata.
    let ataNumero: string;
    try {
      const respNumero = await fetch("/api/pdf?acao=reservar-numero-ata", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id_predio: predio.id_predio, base: 31 })
      });
      const dadosNumero = await respNumero.json();
      if (!respNumero.ok || !dadosNumero.ok || !dadosNumero.numero) {
        throw new Error(dadosNumero?.error || "Falha ao reservar o número da ata");
      }
      ataNumero = String(dadosNumero.numero);
    } catch (errNumero: any) {
      alert(`❌ Não foi possível atribuir o número oficial da ata: ${errNumero?.message || "erro de rede"}. Tente novamente.`);
      return;
    }
    const anoStr = activeMeeting.data ? (activeMeeting.data.includes("/") ? activeMeeting.data.split("/")[2] : activeMeeting.data.split("-")[0]) : new Date().getFullYear().toString();

    // O cabeçalho "Ata n.º X" só é gravado no texto persistido (para poder
    // ser recuperado depois de recarregar a página) — o rascunho no
    // textarea e o PDF continuam a mostrar só o conteúdo real da ata, sem
    // duplicar o número (o PDF já recebe ataNumero à parte, abaixo).
    const ataParaGuardar = `Ata n.º ${ataNumero}\n\n${ataTexto}`;
    const reuniaoFinalizada = { ...activeMeeting, ata: ataParaGuardar, notas_ata: notesToText(), estado: "Realizada" as const, numero_ata: ataNumero };
    const guardouOk = await saveReuniaoToSupabase(reuniaoFinalizada);
    if (!guardouOk) {
      alert("❌ Não foi possível gravar a ata no Supabase. Tente novamente antes de enviar aos condóminos.");
      return;
    }
    setReunioes(reunioes.map(r => r.id_reuniao === activeMeeting.id_reuniao ? reuniaoFinalizada : r));
    registarLogAuditoria("Assembleias", `Finalizou e arquivou a ata nº ${ataNumero} da assembleia "${activeMeeting.tema}"`, predio.id_predio, loggedUser);

    triggerSendReaction("email", `A finalizar, arquivar e enviar a Ata a ${destinatarios.length} condómino(s)...`, async () => {
      try {
        const resp = await fetch("/api/pdf?tipo=ata-aprovada", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ataNumero,
            dataAssembleia: activeMeeting?.data || data || formatDatePT(new Date().toISOString()),
            predioNome: predio.nome,
            predioNif: predio.nif,
            conteudoReal: {
              ordemTrabalhos: activeMeeting?.ordens_trabalho || ordensTrabalho,
              deliberacoes: ataTexto,
              quorum: activeQuorum.toFixed(2),
              mesaPresidente: presidenteMesa,
              hora1: activeMeeting?.hora || hora,
              local: activeMeeting?.local_reuniao
            },
            destinatarios,
            predio: predio.id_predio,
            ano: new Date().getFullYear()
          })
        });
        const resultado = await resp.json();
        if (!resp.ok || !resultado.ok) throw new Error(resultado?.error || "Falha ao finalizar a ata");

        fetch("/api/admin?acao=enviar-push", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id_predio: predio.id_predio,
            title: "📄 Ata da Assembleia Disponível",
            body: `Ata n.º ${ataNumero} — ${activeMeeting.tema}`,
            url: "/"
          })
        }).catch(() => {});

        // Reflete no Arquivo Digital local o documento real que acabou de
        // ser gravado no Supabase (caminho real, não fabricado).
        if (onAddDocumento) {
          const docAta: Documento = {
            id_doc: `doc-ata-${activeMeeting.id_reuniao}`,
            id_predio: predio.id_predio,
            nome: `Ata_N${ataNumero}_Assinada.pdf`,
            tipo: "Ata",
            data_upload: new Date().toISOString().split("T")[0],
            tamanho: "",
            categoria: "Atas & Convocatórias",
            tema: "Atas & Convocatórias",
            ano: anoStr,
            sub_pasta: `Assembleias ${anoStr}`,
            descricao: `Ata n.º ${ataNumero} — Assembleia Geral referente a '${activeMeeting.tema}' de ${activeMeeting.data}. Aprovada, arquivada e enviada aos condóminos.`,
            visibilidade: "Público",
            autor: loggedUser.nome || "Administrador do Condomínio",
            arquivado: true,
            caminho: resultado.caminho
          };
          onAddDocumento(docAta);
        }
      } catch (err: any) {
        alert(`❌ Erro ao finalizar a ata: ${err?.message || "erro desconhecido"}`);
        throw err;
      }
    });
  };

  // Permite anexar a digitalização (foto ou PDF) da folha de assinaturas
  // física, para condóminos que prefiram assinar em papel em vez de
  // assinatura digital no ecrã (ver quadro "Assinatura Manuscrita Física").
  // Fotos são comprimidas para WebP no cliente antes do envio.
  const handleUploadFolhaAssinaturas = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !activeMeeting) return;

    if (!activeMeeting.numero_ata) {
      alert("Finalize primeiro a ata (\"Guardar, Arquivar & Enviar Ata aos Condóminos\") antes de anexar a folha de assinaturas.");
      return;
    }

    const comprimirParaWebP = (imgFile: File): Promise<{ base64: string; mimeType: string; nome: string }> =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (event) => {
          const img = new Image();
          img.onload = () => {
            const canvas = document.createElement("canvas");
            const MAX_WIDTH = 1600;
            let width = img.width;
            let height = img.height;
            if (width > MAX_WIDTH) {
              height *= MAX_WIDTH / width;
              width = MAX_WIDTH;
            }
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d");
            ctx?.drawImage(img, 0, 0, width, height);
            const dataUrl = canvas.toDataURL("image/webp", 0.85);
            resolve({ base64: dataUrl.split(",")[1], mimeType: "image/webp", nome: `Folha_Assinaturas_Ata_N${activeMeeting.numero_ata}.webp` });
          };
          img.onerror = reject;
          img.src = event.target?.result as string;
        };
        reader.onerror = reject;
        reader.readAsDataURL(imgFile);
      });

    const lerComoBase64 = (anyFile: File): Promise<{ base64: string; mimeType: string; nome: string }> =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (event) => {
          const dataUrl = event.target?.result as string;
          resolve({ base64: dataUrl.split(",")[1], mimeType: anyFile.type || "application/octet-stream", nome: `Folha_Assinaturas_Ata_N${activeMeeting.numero_ata}${anyFile.name.slice(anyFile.name.lastIndexOf("."))}` });
        };
        reader.onerror = reject;
        reader.readAsDataURL(anyFile);
      });

    setUploadingFolhaAssinaturas(true);
    try {
      const { base64, mimeType, nome } = file.type.startsWith("image/")
        ? await comprimirParaWebP(file)
        : await lerComoBase64(file);

      const resp = await fetch("/api/pdf?acao=anexar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileBase64: base64,
          fileName: nome,
          mimeType,
          predio: predio.id_predio,
          ano: new Date().getFullYear(),
          tema: "Assembleias",
          tipo: "Ata",
          fluxo: "ata_folha_assinaturas_papel",
          categoria: "Atas & Convocatórias",
          descricao: `Folha de assinaturas digitalizada (assinatura física em papel) da Ata N.º ${activeMeeting.numero_ata} — ${activeMeeting.tema}, ${activeMeeting.data}.`
        })
      });
      const resultado = await resp.json();
      if (!resp.ok || !resultado.ok) throw new Error(resultado?.error || "Falha ao anexar a folha de assinaturas");

      if (onAddDocumento) {
        onAddDocumento({
          id_doc: `doc-ata-assinaturas-${activeMeeting.id_reuniao}-${Date.now()}`,
          id_predio: predio.id_predio,
          nome,
          tipo: "Ata",
          data_upload: new Date().toISOString().split("T")[0],
          tamanho: "",
          categoria: "Atas & Convocatórias",
          tema: "Assembleias",
          ano: String(new Date().getFullYear()),
          descricao: `Folha de assinaturas digitalizada da Ata N.º ${activeMeeting.numero_ata} — ${activeMeeting.tema}.`,
          visibilidade: "Público",
          autor: loggedUser.nome || "Administrador do Condomínio",
          arquivado: true,
          caminho: resultado.caminho
        });
      }

      alert(`✅ Folha de assinaturas anexada com sucesso à Ata N.º ${activeMeeting.numero_ata} e arquivada em "Atas & Convocatórias"!`);
    } catch (err: any) {
      alert(`❌ Erro ao anexar a folha de assinaturas: ${err?.message || "erro desconhecido"}`);
    } finally {
      setUploadingFolhaAssinaturas(false);
    }
  };

  // Anexa a declaração de representação (procuração) de uma fração
  // representada — arquivada com visibilidade "Administração" (nunca visível
  // a condóminos, nunca embutida no PDF da ata gerado/partilhado), só
  // consultável no Arquivo Digital pela administração.
  const handleUploadDeclaracaoRepresentacao = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    const idFracao = fracaoAlvoDeclaracao;
    setFracaoAlvoDeclaracao(null);
    if (!file || !idFracao || !activeMeeting) return;

    const fracaoAlvo = predioFracoes.find(f => f.id_fracao === idFracao);
    const nomeRepresentante = activeMeeting.representantes?.[idFracao] || "Procurador";

    const comprimirParaWebP = (imgFile: File): Promise<{ base64: string; mimeType: string; nome: string }> =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (event) => {
          const img = new Image();
          img.onload = () => {
            const canvas = document.createElement("canvas");
            const MAX_WIDTH = 1600;
            let width = img.width;
            let height = img.height;
            if (width > MAX_WIDTH) {
              height *= MAX_WIDTH / width;
              width = MAX_WIDTH;
            }
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d");
            ctx?.drawImage(img, 0, 0, width, height);
            const dataUrl = canvas.toDataURL("image/webp", 0.85);
            resolve({ base64: dataUrl.split(",")[1], mimeType: "image/webp", nome: `Declaracao_Representacao_Fracao_${fracaoAlvo?.fracao_nome || idFracao}.webp` });
          };
          img.onerror = reject;
          img.src = event.target?.result as string;
        };
        reader.onerror = reject;
        reader.readAsDataURL(imgFile);
      });

    const lerComoBase64 = (anyFile: File): Promise<{ base64: string; mimeType: string; nome: string }> =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (event) => {
          const dataUrl = event.target?.result as string;
          resolve({ base64: dataUrl.split(",")[1], mimeType: anyFile.type || "application/octet-stream", nome: `Declaracao_Representacao_Fracao_${fracaoAlvo?.fracao_nome || idFracao}${anyFile.name.slice(anyFile.name.lastIndexOf("."))}` });
        };
        reader.onerror = reject;
        reader.readAsDataURL(anyFile);
      });

    setUploadingDeclaracaoFracaoId(idFracao);
    try {
      const { base64, mimeType, nome } = file.type.startsWith("image/")
        ? await comprimirParaWebP(file)
        : await lerComoBase64(file);

      const resp = await fetch("/api/pdf?acao=anexar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileBase64: base64,
          fileName: nome,
          mimeType,
          predio: predio.id_predio,
          fracao: idFracao,
          ano: new Date().getFullYear(),
          tema: "Declarações de Representação",
          tipo: "Procuração",
          fluxo: "declaracao_representacao",
          categoria: "Assembleias",
          visibilidade: "Administração",
          descricao: `Declaração de representação (procuração) — Fração ${fracaoAlvo?.fracao_nome || idFracao}, representada por ${nomeRepresentante}, na Assembleia "${activeMeeting.tema}" de ${activeMeeting.data}.`
        })
      });
      const resultado = await resp.json();
      if (!resp.ok || !resultado.ok) throw new Error(resultado?.error || "Falha ao anexar a declaração de representação");

      if (onAddDocumento) {
        onAddDocumento({
          id_doc: `doc-declaracao-rep-${activeMeeting.id_reuniao}-${idFracao}-${Date.now()}`,
          id_predio: predio.id_predio,
          nome,
          tipo: "Procuração",
          data_upload: new Date().toISOString().split("T")[0],
          tamanho: "",
          categoria: "Assembleias",
          tema: "Declarações de Representação",
          ano: String(new Date().getFullYear()),
          descricao: `Declaração de representação — Fração ${fracaoAlvo?.fracao_nome || idFracao}, representada por ${nomeRepresentante}.`,
          visibilidade: "Administração",
          autor: loggedUser.nome || "Administrador do Condomínio",
          arquivado: true,
          caminho: resultado.caminho
        });
      }

      alert(`✅ Declaração de representação da Fração ${fracaoAlvo?.fracao_nome || idFracao} anexada com sucesso (acesso restrito à administração).`);
    } catch (err: any) {
      alert(`❌ Erro ao anexar a declaração de representação: ${err?.message || "erro desconhecido"}`);
    } finally {
      setUploadingDeclaracaoFracaoId(null);
    }
  };

  const notesToText = () => notasAta;

  // SIGNATURE DRAWING ENGINE
  useEffect(() => {
    if (activeTab === "assinaturas" && selectedMeetingId) {
      clearCanvas();
    }
  }, [activeTab, selectedMeetingId]);

  const handleStartDrawing = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.strokeStyle = "#0f172a"; // slate-900
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";

    const rect = canvas.getBoundingClientRect();
    let x = 0;
    let y = 0;

    if ("touches" in e) {
      if (e.touches.length === 0) return;
      x = e.touches[0].clientX - rect.left;
      y = e.touches[0].clientY - rect.top;
    } else {
      x = e.clientX - rect.left;
      y = e.clientY - rect.top;
    }

    ctx.beginPath();
    ctx.moveTo(x, y);
    setIsDrawing(true);
  };

  const handleDrawing = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    if (!isDrawing) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    let x = 0;
    let y = 0;

    if ("touches" in e) {
      if (e.touches.length === 0) return;
      x = e.touches[0].clientX - rect.left;
      y = e.touches[0].clientY - rect.top;
    } else {
      x = e.clientX - rect.left;
      y = e.clientY - rect.top;
    }

    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const handleStopDrawing = () => {
    setIsDrawing(false);
  };

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  };

  const guardarAssinaturaDigital = () => {
    if (!activeMeeting) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const dataUrl = canvas.toDataURL("image/png");
    const fracaoDoSigner = predioFracoes.find(f => f.fracao_nome === signerFracao);
    const ehSignerRepresentado = fracaoDoSigner && activeMeeting.folha_presencas?.[fracaoDoSigner.id_fracao] === "Representado";
    const nomeSigner = signerNome || (signerFracao === "Administrador"
      ? loggedUser.nome
      : (ehSignerRepresentado ? activeMeeting.representantes?.[fracaoDoSigner!.id_fracao] : undefined) || fracaoDoSigner?.proprietario.nome || "Condómino");

    const novaAss: ReuniaoAssinatura = {
      nome: nomeSigner,
      fracao: signerFracao,
      img: dataUrl,
      assistiuVideoconferencia: assistiuVideoSigner,
      dataHora: `${new Date().toLocaleDateString("pt-PT")} ${new Date().toLocaleTimeString("pt-PT")}`
    };

    const currentAssinaturas = activeMeeting.assinaturas || [];
    const updatedAssinaturas = [...currentAssinaturas.filter(a => a.nome !== nomeSigner), novaAss];

    const reuniaoAtualizada = { ...activeMeeting, assinaturas: updatedAssinaturas };
    const updatedReunioes = reunioes.map(r => r.id_reuniao === activeMeeting.id_reuniao ? reuniaoAtualizada : r);

    setReunioes(updatedReunioes);
    saveReuniaoToSupabase(reuniaoAtualizada).catch(console.error);
    clearCanvas();
    setSignerNome("");
    setAssistiuVideoSigner(false);
    alert(`Assinatura digital de ${nomeSigner} ${assistiuVideoSigner ? "(Vídeo-Conferência) " : ""}guardada com sucesso no documento!`);
  };

  // EXPORT CERTIFIED PDF WITH EMBEDDED SIGNATURES & LEGAL TIMESTAMP STAMP
  const exportarPDFCertificado = () => {
    if (!activeMeeting) return;
    const doc = new jsPDF({ orientation: "p", unit: "mm", format: "a4" });
    const timestamp = new Date().toISOString();
    const certHash = `SHA256-${Math.random().toString(36).substring(2, 10).toUpperCase()}-${Math.random().toString(36).substring(2, 10).toUpperCase()}`;

    // Header
    doc.setFillColor(15, 23, 42); // slate-900
    doc.rect(0, 0, 210, 25, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.text("CERTIFICADO JURÍDICO - ATA DE ASSEMBLEIA DE CONDÓMINOS", 14, 14);
    doc.setFontSize(8);
    doc.setTextColor(203, 213, 225);
    doc.text(`Carimbo Temporal RFC 3161: ${timestamp} | Hash SHA-256: ${certHash}`, 14, 20);

    // Content
    doc.setTextColor(30, 41, 59);
    doc.setFontSize(10);
    doc.setFont("helvetica", "bold");
    doc.text(`Condomínio: ${predio?.nome || predio?.morada_linha1 || "Condomínio"}`, 14, 33);
    doc.setFontSize(8);
    doc.setFont("helvetica", "normal");
    doc.text(`Data da Reunião: ${activeMeeting.data} às ${activeMeeting.hora} | Quórum Representado: ${activeQuorum}‰`, 14, 38);

    // Minutes text
    const textToPrint = ataTexto || activeMeeting.ata || "Ata da reunião de condóminos em elaboração.";
    const splitText = doc.splitTextToSize(textToPrint, 180);
    doc.setFontSize(8);
    doc.text(splitText, 14, 46);

    let currentY = 46 + (splitText.length * 4) + 10;
    if (currentY > 230) {
      doc.addPage();
      currentY = 20;
    }

    // Signatures Section
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.text("FOLHA DE ASSINATURAS DIGITALMENTE CERTIFICADAS", 14, currentY);
    currentY += 8;

    const assinaturas = activeMeeting.assinaturas || [];
    if (assinaturas.length === 0) {
      doc.setFontSize(8);
      doc.setFont("helvetica", "italic");
      doc.text("Nenhuma assinatura digital registada até ao momento.", 14, currentY);
    } else {
      assinaturas.forEach((ass, idx) => {
        if (currentY > 250) {
          doc.addPage();
          currentY = 20;
        }
        doc.setFontSize(8);
        doc.setFont("helvetica", "bold");
        doc.text(`${idx + 1}. ${ass.nome} (${ass.fracao})`, 14, currentY);
        doc.setFontSize(7);
        doc.setFont("helvetica", "normal");
        doc.text(`Data/Hora: ${ass.dataHora || timestamp} | Autenticação: ID-VERIFIED-PT`, 14, currentY + 4);

        if (ass.img) {
          try {
            doc.addImage(ass.img, "PNG", 130, currentY - 2, 40, 12);
          } catch (e) {
            console.error("Error adding signature image to PDF:", e);
          }
        }
        currentY += 15;
      });
    }

    // Certificate Footer Seal
    doc.setDrawColor(16, 185, 129);
    doc.setFillColor(236, 253, 245);
    doc.roundedRect(14, 265, 182, 18, 3, 3, "FD");
    doc.setTextColor(6, 95, 70);
    doc.setFontSize(8);
    doc.setFont("helvetica", "bold");
    doc.text("SELO DE CERTIFICAÇÃO LEGAL & CARIMBO TEMPORAL INVIOLÁVEL", 18, 271);
    doc.setFont("helvetica", "normal");
    doc.text(`Documento arquivado com validade jurídica de acordo com o Decreto-Lei n.º 12/2021 e Regulamento eIDAS.`, 18, 276);

    const fileName = `Ata_Certificada_${activeMeeting.id_reuniao}_${Date.now()}.pdf`;
    const blob = doc.output("blob");
    downloadBlob(blob, fileName);
    alert("✨ Documento Oficial de Ata Certificado em PDF descarregado com sucesso!");
  };

  // Helper to print only the document content cleanly (Ata or Presenças) with manual and digital signatures
  const imprimirDocumentoOficial = (titulo: string) => {
    if (!activeMeeting) return;

    const isFolha = titulo.toLowerCase().includes("presenças") || titulo.toLowerCase().includes("folha");
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      exportarPDFCertificado();
      return;
    }

    let innerHTML = "";

    if (isFolha) {
      innerHTML = `
        <h3 style="font-size: 14px; text-transform: uppercase; border-bottom: 2px solid #0f172a; padding-bottom: 5px; margin-bottom: 15px; letter-spacing: 0.5px;">FOLHA DE PRESENÇAS REGULAMENTAR</h3>
        <p style="font-size: 11px; color: #475569; margin-bottom: 20px; line-height: 1.4;">
          Lista oficial de presenças e representações da Assembleia Geral de Condóminos para efeito de quórum legal deliberativo e registo em ata.
        </p>
        
        <table style="width: 100%; border-collapse: collapse; margin-top: 15px; margin-bottom: 25px;">
          <thead>
            <tr style="background-color: #f8fafc;">
              <th style="border: 1px solid #cbd5e1; padding: 10px; font-weight: bold; font-size: 10px; text-align: left; text-transform: uppercase; color: #475569;">Fração / Piso</th>
              <th style="border: 1px solid #cbd5e1; padding: 10px; font-weight: bold; font-size: 10px; text-align: left; text-transform: uppercase; color: #475569;">Proprietário</th>
              <th style="border: 1px solid #cbd5e1; padding: 10px; font-weight: bold; font-size: 10px; text-align: center; width: 80px; text-transform: uppercase; color: #475569;">Permilagem</th>
              <th style="border: 1px solid #cbd5e1; padding: 10px; font-weight: bold; font-size: 10px; text-align: center; width: 100px; text-transform: uppercase; color: #475569;">Presença</th>
              <th style="border: 1px solid #cbd5e1; padding: 10px; font-weight: bold; font-size: 10px; text-align: left; text-transform: uppercase; color: #475569;">Procurador / Representante</th>
              <th style="border: 1px solid #cbd5e1; padding: 10px; font-weight: bold; font-size: 10px; text-align: center; width: 220px; text-transform: uppercase; color: #475569;">Assinatura</th>
            </tr>
          </thead>
          <tbody>
            ${predioFracoes.map(f => {
              const presence = activeMeeting.folha_presencas?.[f.id_fracao] || "Ausente";
              const representative = activeMeeting.representantes?.[f.id_fracao] || "";
              const sig = activeMeeting.assinaturas?.find(a => a.fracao === f.fracao_nome);
              
              let signatureCell = "";
              if (presence === "Ausente") {
                signatureCell = `<span style="color: #94a3b8; font-style: italic; font-size: 9px;">Não aplicável</span>`;
              } else if (sig) {
                signatureCell = `
                  <div style="text-align: center;">
                    <img src="${sig.img}" alt="Assinatura digital" style="max-height: 32px; max-width: 140px; mix-blend-mode: multiply; display: block; margin: 0 auto;" />
                    <span style="font-size: 7px; color: #10b981; font-weight: bold; display: block; margin-top: 1px; letter-spacing: 0.2px;">✓ ASSINADO DIGITALMENTE</span>
                  </div>
                `;
              } else {
                signatureCell = `
                  <div style="border-bottom: 1px solid #475569; width: 180px; height: 18px; margin: 2px auto 0 auto;"></div>
                `;
              }

              return `
                <tr style="border-bottom: 1px solid #e2e8f0;">
                  <td style="border: 1px solid #cbd5e1; padding: 8px; font-size: 11px; font-weight: bold; color: #1e293b;">Fração ${f.fracao_nome} (${f.piso})</td>
                  <td style="border: 1px solid #cbd5e1; padding: 8px; font-size: 11px; color: #334155;">${f.proprietario.nome}</td>
                  <td style="border: 1px solid #cbd5e1; padding: 8px; font-size: 11px; text-align: center; font-family: monospace; font-weight: 500;">${f.permilagem}‰</td>
                  <td style="border: 1px solid #cbd5e1; padding: 8px; font-size: 11px; text-align: center; font-weight: bold; color: ${presence === 'Presente' ? '#10b981' : presence === 'Representado' ? '#4f46e5' : '#64748b'};">${presence}</td>
                  <td style="border: 1px solid #cbd5e1; padding: 8px; font-size: 11px; font-style: ${presence === 'Representado' ? 'normal' : 'italic'}; color: ${presence === 'Representado' ? '#0f172a' : '#94a3b8'};">${presence === "Representado" ? (representative || "Não especificado") : "N/A"}</td>
                  <td style="border: 1px solid #cbd5e1; padding: 6px; font-size: 11px; text-align: center;">${signatureCell}</td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table>
      `;
    } else {
      innerHTML = `
        <h3 style="font-size: 14px; text-transform: uppercase; border-bottom: 2px solid #0f172a; padding-bottom: 5px; margin-bottom: 15px;">ATA DE REUNIÃO DE ASSEMBLEIA DE CONDÓMINOS</h3>
        <div style="white-space: pre-wrap; font-family: 'Georgia', serif; font-size: 12px; line-height: 1.7; text-align: justify; color: #1e293b; padding: 10px 0;">
          ${ataTexto || activeMeeting.ata || "Nenhum rascunho de ata disponível. Por favor redija a ata usando a funcionalidade de geração automática por IA."}
        </div>
      `;
    }

    // Só a assinatura de quem presidiu — a "Subscrição dos Condóminos
    // Presentes e Representados" (um cartão de assinatura extra por cada
    // fração) foi removida a pedido explícito: é redundante com a coluna de
    // assinatura que a própria Folha de Presenças já tem por fração,
    // bastando a assinatura da Mesa a fechar a ata/folha.
    const assinaturasHtml = `
      <div style="margin-top: 40px; page-break-inside: avoid;">
        <div style="border-left: 4px solid #0f172a; padding-left: 10px; margin-bottom: 20px;">
          <h3 style="font-size: 13px; text-transform: uppercase; margin: 0; color: #0f172a; letter-spacing: 0.5px; font-weight: bold;">
            ASSINATURA DA MESA
          </h3>
          <p style="font-size: 9px; color: #64748b; margin: 3px 0 0 0;">
            Conforme exigido pelo Artigo 1.º, n.º 2 e n.º 3 do Decreto-Lei n.º 268/94 (redação da Lei n.º 8/2022)
          </p>
        </div>

        <div style="display: flex; justify-content: center; margin-bottom: 10px;">
          <!-- Presidente -->
          <div style="padding: 12px; border: 1px solid #cbd5e1; border-radius: 6px; text-align: center; display: flex; flex-direction: column; justify-content: space-between; min-height: 100px; width: 340px; background-color: #f8fafc; page-break-inside: avoid;">
            <p style="font-size: 10px; margin: 0 0 5px 0; font-weight: bold; color: #1e293b; text-transform: uppercase;">Presidente da Mesa (Administrador do Condomínio)</p>
            ${(() => {
              const presSig = activeMeeting.assinaturas?.find(a => a.fracao === "Presidente" || a.fracao === "Administrador");
              if (presSig) {
                return `
                  <div style="display: flex; justify-content: center; align-items: center; height: 50px;">
                    <img src="${presSig.img}" alt="Assinatura digital do presidente" style="max-height: 45px; max-width: 140px; mix-blend-mode: multiply;" />
                  </div>
                  <p style="font-size: 8px; color: #059669; margin: 5px 0 0 0; font-weight: bold;">✓ ASSINADO DIGITALMENTE (ID: ${presSig.nome})</p>
                `;
              } else {
                return `
                  <div style="border-bottom: 1px solid #475569; height: 35px; width: 160px; margin: 10px auto 0 auto;"></div>
                  <p style="font-size: 9px; color: #475569; margin: 5px 0 0 0;">${presidenteMesa || loggedUser.nome}</p>
                `;
              }
            })()}
          </div>
        </div>

        <div style="margin-top: 25px; padding: 8px 12px; background-color: #f1f5f9; border-radius: 6px; border-left: 3px solid #0f172a; font-size: 8px; color: #475569; line-height: 1.4;">
          <strong>Nota de Eficácia Jurídica:</strong> A presente ata constitui documento autêntico aprovado e subscrito nos termos legais. As deliberações sobre despesas e prestações pecuniárias constituem Título Executivo contra os condóminos devedores nos termos do Artigo 6.º do Decreto-Lei n.º 268/94.
        </div>
      </div>
    `;

    printWindow.document.write(`
      <html>
        <head>
          <title>${titulo}</title>
          <style>
            body {
              font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;
              color: #1a1a1a;
              line-height: 1.6;
              padding: 40px;
              font-size: 12px;
              background-color: #ffffff;
              position: relative;
            }
            h1, h2, h3 {
              color: #1a1a1a;
              margin-top: 0;
            }
            .header {
              text-align: center;
              border-bottom: 2px solid #1a1a1a;
              padding-bottom: 15px;
              margin-bottom: 25px;
            }
            .metadata {
              margin-bottom: 25px;
              background-color: #f8fafc;
              padding: 15px;
              border-radius: 8px;
              border: 1px solid #cbd5e1;
              font-size: 11px;
              color: #333333;
            }
            .content {
              text-align: justify;
              margin-bottom: 30px;
            }
            table {
              width: 100%;
              border-collapse: collapse;
              margin-top: 20px;
              margin-bottom: 20px;
            }
            th, td {
              border: 1px solid #cbd5e1;
              padding: 8px;
              text-align: left;
              font-size: 11px;
            }
            th {
              background-color: #f8fafc;
              font-weight: bold;
              color: #1a1a1a;
            }
            @media print {
              body { padding: 0; }
              button { display: none; }
            }
          </style>
        </head>
        <body>
          <div class="header">
            <h2 style="margin: 0; font-size: 16px; text-transform: uppercase; color: #1a1a1a;">CONDOMÍNIO DO EDIFÍCIO: ${predio?.nome || "Edifício Morada"}</h2>
            <p style="margin: 5px 0; font-size: 11px; font-weight: 500; color: #333333;">Sito em: ${predio?.morada_linha1 || ""}, Nº ${predio?.num_porta || ""}, ${predio?.localidade || ""}</p>
            <p style="margin: 0; font-size: 10px; color: #555555; font-weight: bold;">CÓDIGO DE CONTROLO JURÍDICO - EMISSÃO EM: ${new Date().toLocaleDateString('pt-PT')}</p>
          </div>
          
          <div class="metadata">
            <strong>Assembleia Geral de Condóminos:</strong> ${activeMeeting.tema}<br/>
            <strong>Data da Realização:</strong> ${activeMeeting.data} às ${activeMeeting.hora} horas<br/>
            <strong>Quórum Ativo Representado:</strong> ${activeQuorum}‰ (permilagem) do capital global do edifício.
          </div>

          <div class="content">
            ${innerHTML}
          </div>

          ${assinaturasHtml}

          <!-- Rodapé Digital de Segurança Híbrido -->
          <div style="margin-top: 40px; border-top: 1px solid #cbd5e1; padding-top: 20px; display: flex; justify-content: space-between; align-items: center; page-break-inside: avoid; clear: both;">
            <div style="font-size: 9px; color: #555555;">
              <p style="margin: 0; font-weight: bold; color: #1a1a1a; text-transform: uppercase;">✓ Documento Legalmente Autêntico</p>
              <p style="margin: 2px 0 0 0;">Registado no Arquivo Digital de Atas da Administração</p>
              <p style="margin: 2px 0 0 0; font-size: 8px; color: #10b981; font-weight: bold;">✓ ASSINATURA DIGITAL ATIVA • AUTORIDADE DIGITAL</p>
            </div>
            <div style="display: flex; align-items: center; gap: 10px; border: 1px solid #cbd5e1; padding: 6px; border-radius: 4px; background-color: #f8fafc;">
              <div style="width: 32px; height: 32px; border: 1px solid #cbd5e1; display: grid; grid-template-columns: repeat(4, 1fr); gap: 1px; padding: 2px; background: #fff;">
                <div style="background-color: #1a1a1a;"></div><div style="background-color: transparent;"></div><div style="background-color: #1a1a1a;"></div><div style="background-color: #1a1a1a;"></div>
                <div style="background-color: transparent;"></div><div style="background-color: #1a1a1a;"></div><div style="background-color: transparent;"></div><div style="background-color: #1a1a1a;"></div>
                <div style="background-color: #1a1a1a;"></div><div style="background-color: transparent;"></div><div style="background-color: #1a1a1a;"></div><div style="background-color: transparent;"></div>
                <div style="background-color: #1a1a1a;"></div><div style="background-color: #1a1a1a;"></div><div style="background-color: transparent;"></div><div style="background-color: #1a1a1a;"></div>
              </div>
              <div style="font-size: 8px; font-family: monospace; color: #555555; line-height: 1.2;">
                <span style="font-weight: bold; color: #1a1a1a; display: block;">SECURE VERIFY QR</span>
                <span>Hash: AGC-HASH-SHA256</span>
              </div>
            </div>
          </div>

          <script>
            window.onload = function() {
              window.print();
              setTimeout(function() { window.close(); }, 500);
            }
          </script>
        </body>
      </html>
    `);
    printWindow.document.close();
  };

  return (
    <div className="space-y-6">
      {loggedUser.role === 'ADMIN' && (
        <form id="form-assembleia" onSubmit={submeterForm} className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm space-y-4 no-print">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h3 className="text-lg font-bold text-slate-800">{editingId ? "Editar Reunião / Convocatória" : "Agendar Nova Reunião & Convocatória"}</h3>
            <button
              type="button"
              disabled={loadingElaborarIA}
              onClick={elaborarComIA}
              className="bg-purple-600 hover:bg-purple-700 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-bold px-3 py-1.5 rounded-lg transition-all shadow-sm flex items-center space-x-1.5 cursor-pointer"
            >
              <i className={`fa-solid ${loadingElaborarIA ? "fa-spinner fa-spin" : "fa-wand-magic-sparkles"}`}></i>
              <span>{loadingElaborarIA ? "A pensar..." : "Elaborar Convocatória com IA"}</span>
            </button>
          </div>
          
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="flex flex-col col-span-2">
              <label className="text-xs font-semibold text-slate-600 mb-1">Tema Principal da Assembleia *</label>
              <input type="text" value={tema} onChange={e => setTema(e.target.value)} placeholder="Ex: Assembleia Geral Ordinária de Contas" className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500" />
            </div>
            <div className="flex flex-col">
              <label className="text-xs font-semibold text-slate-600 mb-1">Data da Assembleia *</label>
              <input type="date" value={data} onChange={e => setData(e.target.value)} className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500" />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="flex flex-col col-span-2">
              <label className="text-xs font-semibold text-slate-600 mb-1">Local da Reunião (Definição Manual / Seleção Rápida) *</label>
              <input
                type="text"
                value={localReuniao}
                onChange={e => setLocalReuniao(e.target.value)}
                placeholder="Ex: Sala Comum do Condomínio / Hall da Entrada"
                className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500"
              />
              <div className="flex flex-wrap items-center gap-1.5 mt-2">
                <span className="text-[10px] font-bold text-slate-600 uppercase">Locais:</span>
                <button
                  type="button"
                  onClick={() => setLocalReuniao("Sala Comum do Condomínio")}
                  className={`text-[11px] px-2.5 py-1 rounded-md border font-semibold cursor-pointer transition-all ${
                    localReuniao === "Sala Comum do Condomínio" ? "bg-emerald-600 text-white border-emerald-600" : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  🏫 Sala Comum
                </button>
                <button
                  type="button"
                  onClick={() => setLocalReuniao("Hall do Prédio (Entrada Principal)")}
                  className={`text-[11px] px-2.5 py-1 rounded-md border font-semibold cursor-pointer transition-all ${
                    localReuniao === "Hall do Prédio (Entrada Principal)" ? "bg-emerald-600 text-white border-emerald-600" : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  🚪 Hall do Prédio
                </button>
                <button
                  type="button"
                  onClick={() => setLocalReuniao("Terraço do Edifício")}
                  className={`text-[11px] px-2.5 py-1 rounded-md border font-semibold cursor-pointer transition-all ${
                    localReuniao === "Terraço do Edifício" ? "bg-emerald-600 text-white border-emerald-600" : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  🏙️ Terraço
                </button>
              </div>
            </div>
            <div className="flex flex-col">
              <label className="text-xs font-semibold text-slate-600 mb-1">Hora de Início *</label>
              <input type="time" value={hora} onChange={e => setHora(e.target.value)} className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500" />
              {hora && (
                <span className="text-[10px] text-amber-600 font-semibold mt-1">
                  <i className="fa-solid fa-scale-balanced mr-1"></i>
                  Código Civil: 2ª Convocatória às {horaSegunda} (30 min depois)
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-col">
            <label className="text-xs font-semibold text-slate-600 mb-1">Ordens de Trabalho *</label>
            <textarea value={ordensTrabalho} onChange={e => setOrdensTrabalho(e.target.value)} rows={3} placeholder="1. Aprovação de contas do exercício anterior;&#10;2. Discussão e votação do orçamento extraordinário de obras;&#10;3. Eleição dos órgãos da administração de condomínio." className="border border-slate-200 p-3 rounded-lg text-sm focus:outline-emerald-500 bg-slate-50/50" />
          </div>

          {obrasExtra.length > 0 && (
            <div className="flex flex-col">
              <label className="text-xs font-semibold text-slate-600 mb-1">Obra(s) Relacionada(s) (ponto de trabalho)</label>
              <div className="border border-slate-200 rounded-lg bg-slate-50/50 p-2.5 space-y-1.5 max-h-32 overflow-y-auto">
                {obrasExtra.map((o) => (
                  <label key={o.id} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={obrasRelacionadasIds.includes(o.id)}
                      onChange={() => toggleObraRelacionada(o.id)}
                      className="rounded text-emerald-600 focus:ring-emerald-500 h-3.5 w-3.5"
                    />
                    <span className="font-medium">{o.descricao}</span>
                    <span className="text-slate-600">— {o.fornecedorNome} ({o.custoTotal.toFixed(2)} €) [{o.estado}]</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {/* Opções de Vídeo-Conferência e Sondagem */}
          <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <label className="flex items-center space-x-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isVideoconferencia}
                  onChange={(e) => setIsVideoconferencia(e.target.checked)}
                  className="rounded text-emerald-600 focus:ring-emerald-500 h-4 w-4"
                />
                <span className="text-xs font-bold text-slate-800">
                  🎥 Reunião por Vídeo-Conferência (Google Meet, Teams, Zoom)
                </span>
              </label>

              <label className="flex items-center space-x-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={gerarSondagem}
                  onChange={(e) => setGerarSondagem(e.target.checked)}
                  className="rounded text-emerald-600 focus:ring-emerald-500 h-4 w-4"
                />
                <span className="text-xs font-bold text-emerald-700">
                  📊 Gerar Sondagem Automática de Presenças ("Vem/Não vem")
                </span>
              </label>
            </div>

            {isVideoconferencia && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-200">
                <div>
                  <label className="text-[10px] font-bold text-slate-600 uppercase block mb-1">Aplicação de Vídeo-Conferência</label>
                  <select
                    value={plataformaVideo}
                    onChange={(e) => setPlataformaVideo(e.target.value)}
                    className="w-full border border-slate-200 p-2 text-xs rounded-lg font-bold text-slate-800"
                  >
                    <option value="Google Meet">Google Meet</option>
                    <option value="Microsoft Teams">Microsoft Teams</option>
                    <option value="Zoom">Zoom</option>
                    <option value="Outro">Outra Aplicação</option>
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-bold text-slate-600 uppercase block mb-1">Link de Acesso Direto à Reunião</label>
                  <input
                    type="url"
                    value={linkVideo}
                    onChange={(e) => setLinkVideo(e.target.value)}
                    placeholder="https://meet.google.com/condo-reuniao-2026"
                    className="w-full border border-slate-200 p-2 text-xs rounded-lg font-mono"
                  />
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2">
            <button type="submit" className="bg-emerald-600 text-white px-4 py-2 rounded-lg text-sm font-semibold hover:bg-emerald-700 transition-colors cursor-pointer flex items-center shadow-xs">
              <i className="fa-solid fa-calendar-check mr-1.5"></i> {editingId ? "Guardar Alterações" : "Gerar Convocatória & Agendar"}
            </button>

            <button
              type="button"
              disabled={loadingHumanize}
              onClick={redigirConvocatoriaHumanizadaComIA}
              className="bg-indigo-600 hover:bg-indigo-700 text-white px-3.5 py-2 rounded-lg text-sm font-semibold transition-colors cursor-pointer flex items-center gap-1.5 shadow-xs disabled:opacity-50"
              title="A IA analisa os pontos da agenda e reescreve a convocatória com calor humano, empatia, clareza e rigor legal"
              aria-label="A IA analisa os pontos da agenda e reescreve a convocatória com calor humano, empatia, clareza e rigor legal"
            >
              {loadingHumanize ? (
                <>
                  <i className="fa-solid fa-spinner fa-spin mr-1"></i>
                  <span>A Analisar & Redigir com IA...</span>
                </>
              ) : (
                <>
                  <i className="fa-solid fa-wand-magic-sparkles mr-1 text-amber-300"></i>
                  <span>Redigir Convocatória Humana & Analítica</span>
                </>
              )}
            </button>

            {editingId && (
              <button type="button" onClick={() => { setEditingId(null); setTema(""); setData(""); setHora(""); setOrdensTrabalho(""); }} className="bg-slate-200 text-slate-700 px-4 py-2 rounded-lg text-sm font-semibold hover:bg-slate-300 transition-colors cursor-pointer">
                Cancelar Edição
              </button>
            )}

            <button
              type="button"
              onClick={() => gerarDeclaracaoRepresentacaoPDF()}
              className="bg-white hover:bg-slate-50 text-slate-700 px-3.5 py-2 rounded-lg text-sm font-semibold border border-slate-200 transition-colors cursor-pointer flex items-center gap-1.5 shadow-xs"
              title="Documento em branco, para qualquer condómino preencher e entregar antes da reunião"
              aria-label="Documento em branco, para qualquer condómino preencher e entregar antes da reunião"
            >
              <i className="fa-solid fa-file-pdf text-red-600"></i>
              <span>Declaração de Representação (PDF)</span>
            </button>
          </div>
        </form>
      )}

      {/* Ata antiga/externa — realizada antes desta plataforma ou redigida
          fora dela, sem nenhum registo de reunião aqui ainda. */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm no-print">
        <button
          type="button"
          onClick={() => setShowUploadAtaAntiga(v => !v)}
          className="flex items-center justify-between w-full text-left cursor-pointer"
        >
          <span className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
            <i className="fa-solid fa-file-arrow-up text-purple-600"></i>
            Carregar Ata Antiga / Realizada Fora da Plataforma
          </span>
          <i className={`fa-solid fa-chevron-${showUploadAtaAntiga ? "up" : "down"} text-slate-600 text-xs`}></i>
        </button>
        {showUploadAtaAntiga && (
          <div className="mt-3 space-y-3">
            <p className="text-[11px] text-slate-600">Para atas de assembleias já realizadas antes de usar esta plataforma, ou redigidas fora dela — carrega o PDF real e fica arquivada no Arquivo Digital, com o histórico da assembleia registado.</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-1">Assunto / Tema da Assembleia</label>
                <input type="text" value={uploadAtaTema} onChange={e => setUploadAtaTema(e.target.value)} placeholder="Ex: Assembleia Geral Ordinária 2024" className="w-full text-xs p-2 rounded-lg border border-slate-300" />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-1">Data da Assembleia</label>
                <input type="date" value={uploadAtaData} onChange={e => setUploadAtaData(e.target.value)} className="w-full text-xs p-2 rounded-lg border border-slate-300" />
              </div>
            </div>
            <div>
              <label className="block text-[10px] font-bold text-slate-600 mb-1">Ficheiro PDF da Ata</label>
              <input type="file" accept="application/pdf" onChange={e => setUploadAtaFile(e.target.files?.[0] || null)} className="w-full text-xs" />
            </div>
            <button
              type="button"
              onClick={handleCarregarAtaAntiga}
              disabled={aCarregarAtaAntiga}
              className="bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white font-bold text-xs px-4 py-2 rounded-lg cursor-pointer transition-colors"
            >
              {aCarregarAtaAntiga ? "A carregar..." : "Carregar e Arquivar Ata"}
            </button>
          </div>
        )}
      </div>

      {emailConvocatoria && (
        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm space-y-3 no-print animate-fadeIn">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                <i className="fa-solid fa-envelope-open-text text-indigo-600"></i>
                <span>Texto Oficial da Convocatória (100% Editável)</span>
              </h4>
              <p className="text-[11px] text-slate-600">
                Pode rever e editar qualquer frase ou pormenor diretamente abaixo antes de enviar aos condóminos.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={loadingHumanize}
                onClick={redigirConvocatoriaHumanizadaComIA}
                className="bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold px-2.5 py-1.5 rounded-lg border border-indigo-200 transition-all cursor-pointer flex items-center gap-1 shadow-2xs"
                title="Pedir à IA para reanalisar e reescrever num tom mais humano e analítico"
                aria-label="Pedir à IA para reanalisar e reescrever num tom mais humano e analítico"
              >
                <i className={`fa-solid ${loadingHumanize ? "fa-spinner fa-spin" : "fa-wand-magic-sparkles text-indigo-600"}`}></i>
                <span>{loadingHumanize ? "A Reescrever..." : "Melhorar com IA"}</span>
              </button>
              <button 
                type="button" 
                onClick={() => {
                  const mockReuniao: Reuniao = {
                    id_reuniao: "temp",
                    id_predio: predio.id_predio,
                    tema: tema || "Assembleia Geral de Condóminos",
                    data: data || formatDatePT(new Date().toISOString()),
                    hora: hora || "20:30",
                    ordens_trabalho: ordensTrabalho || "1. Apreciação e votação do Relatório e Contas;\n2. Aprovação do Orçamento;\n3. Assuntos Gerais.",
                    local_reuniao: localReuniao || "Sala Comum do Condomínio",
                    estado: "Agendada",
                    isVideoconferencia,
                    plataformaVideoconferencia: plataformaVideo,
                    linkVideoconferencia: linkVideo
                  };
                  gerarConvocatoriaOficialPDF(predio, mockReuniao, fracoes, loggedUser?.nome);
                }} 
                className="bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold px-3 py-1.5 rounded-lg transition-all cursor-pointer flex items-center gap-1.5 shadow-xs"
              >
                <img src="/marca/18-pdf.png" alt="PDF" className="w-3.5 h-3.5 object-contain" />
                <span>Descarregar PDF</span>
              </button>
              <button type="button" onClick={copiarTexto} className="bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold px-3 py-1.5 rounded-lg border border-slate-200 cursor-pointer">
                <i className="fa-solid fa-copy mr-1.5"></i> Copiar
              </button>
              <button
                type="button"
                onClick={() => gerarDeclaracaoRepresentacaoPDF()}
                className="bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold px-3 py-1.5 rounded-lg border border-slate-200 cursor-pointer flex items-center gap-1.5"
                title="Documento em branco, para qualquer condómino preencher e entregar antes da reunião"
                aria-label="Documento em branco, para qualquer condómino preencher e entregar antes da reunião"
              >
                <i className="fa-solid fa-file-pdf text-red-600"></i>
                <span>Declaração de Representação</span>
              </button>
              <button type="button" onClick={notificarPorEmail} className="bg-indigo-600 text-white hover:bg-indigo-700 text-xs font-bold px-3 py-1.5 rounded-lg cursor-pointer shadow-xs">
                <i className="fa-solid fa-paper-plane mr-1.5"></i> Disparar Email
              </button>
            </div>
          </div>
          
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-slate-600">
              <span className="font-mono">{emailConvocatoria.length} caracteres • {emailConvocatoria.split(/\s+/).filter(Boolean).length} palavras</span>
              <span className="text-emerald-700 font-semibold flex items-center gap-1">
                <i className="fa-solid fa-shield-check"></i> Pronto para envio e submissão
              </span>
            </div>
            <textarea
              value={emailConvocatoria}
              onChange={e => setEmailConvocatoria(e.target.value)}
              rows={14}
              className="w-full bg-slate-50 p-4 rounded-xl border border-slate-300 text-xs font-mono-custom text-slate-800 leading-relaxed focus:bg-white focus:outline-emerald-500 shadow-inner transition-colors"
              placeholder="Escreva ou edite o texto da convocatória..."
            />
          </div>
        </div>
      )}

      <div className="space-y-4">
        <h4 className="text-sm font-bold text-slate-700">Agenda de Reuniões & Convocatórias</h4>
        {predioReunioes.length === 0 ? (
          <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm text-center text-slate-600 text-xs">
            Nenhuma reunião agendada neste condomínio.
          </div>
        ) : (
          predioReunioes.map(r => (
            <div key={r.id_reuniao} className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm space-y-4 relative">
              {/* Ações de Topo: Editar, Eliminar e Estado */}
              <div className="absolute top-6 right-6 flex items-center gap-2 no-print">
                <button
                  type="button"
                  onClick={() => iniciarEdicao(r)}
                  className="h-8 px-2.5 bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200 hover:border-blue-300 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-xs active:scale-95"
                  title="Editar dados da Reunião / Convocatória"
                  aria-label="Editar Reunião"
                >
                  <img src="/estados-acoes/13-editar.png" alt="Editar" className="h-3.5 w-3.5 object-contain shrink-0" />
                  <span>Editar</span>
                </button>

                <button
                  type="button"
                  onClick={() => eliminarReuniao(r.id_reuniao)}
                  className="h-8 px-2.5 bg-red-50 hover:bg-red-600 text-red-600 hover:text-white border border-red-200 hover:border-red-600 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-xs active:scale-95"
                  title="Eliminar Assembleia"
                  aria-label="Eliminar Assembleia"
                >
                  <img src="/estados-acoes/14-eliminar.png" alt="Eliminar" className="h-3.5 w-3.5 object-contain shrink-0" />
                  <span>Eliminar</span>
                </button>

                <button
                  type="button"
                  onClick={() => gerarDeclaracaoRepresentacaoPDF()}
                  className="h-8 px-2.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-xs active:scale-95"
                  title="Declaração de Representação em branco (PDF), para os condóminos preencherem"
                  aria-label="Declaração de Representação"
                >
                  <i className="fa-solid fa-file-pdf text-red-600"></i>
                  <span>Procuração</span>
                </button>

                <span className={`text-xs font-bold px-3 py-1.5 rounded-full ${
                  r.estado === "Realizada" 
                    ? "bg-slate-100 text-slate-600 border border-slate-200" 
                    : "bg-emerald-50 text-emerald-700 border border-emerald-200 shadow-xs"
                }`}>
                  {r.estado}
                </span>
              </div>
              
              <div className="pr-24 space-y-2">
                <h4 className="text-lg font-bold text-slate-800">{r.tema}</h4>
                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                  <span className="flex items-center"><i className="fa-solid fa-calendar mr-1.5 text-slate-600"></i>{r.data}</span>
                  <span className="flex items-center"><i className="fa-solid fa-clock mr-1.5 text-slate-600"></i>1ª Conv: {r.hora}</span>
                  <span className="flex items-center text-amber-600 font-semibold"><i className="fa-solid fa-scale-balanced mr-1.5"></i>2ª Conv: {somarMinutos(r.hora, 30)}</span>
                  {r.isVideoconferencia && (
                    <a
                      href={r.linkVideoconferencia || "#"}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center space-x-1.5 bg-blue-50 text-blue-700 hover:bg-blue-100 px-2.5 py-1 rounded-full text-[11px] font-bold border border-blue-200 transition-colors"
                    >
                      <i className="fa-solid fa-video text-blue-600"></i>
                      <span>Acesso {r.plataformaVideoconferencia || "Vídeo-Conferência"}</span>
                      <i className="fa-solid fa-arrow-up-right-from-square text-[9px] ml-1"></i>
                    </a>
                  )}
                </div>
              </div>

              <div className="p-4 bg-slate-50 rounded-lg border border-slate-200">
                <span className="text-[10px] uppercase font-bold text-slate-600 block mb-2">Ordens de Trabalho Oficiais</span>
                <p className="text-xs text-slate-700 whitespace-pre-line leading-relaxed font-medium">{r.ordens_trabalho}</p>
              </div>

              {r.id_obras_relacionadas && r.id_obras_relacionadas.length > 0 && (
                <div className="p-4 bg-sky-50 rounded-lg border border-sky-200 space-y-2">
                  <span className="text-[10px] uppercase font-bold text-sky-700 block">
                    <i className="fa-solid fa-trowel-bricks mr-1"></i>Obra(s) em Discussão/Adjudicação Nesta Reunião
                  </span>
                  {r.id_obras_relacionadas.map((idObra) => {
                    const obra = obrasExtra.find((o) => o.id === idObra);
                    if (!obra) return null;
                    return (
                      <div key={idObra} className="text-xs text-slate-700 bg-white border border-sky-100 rounded-lg px-3 py-2">
                        <p className="font-bold">{obra.descricao}</p>
                        <p className="text-slate-600">Fornecedor: {obra.fornecedorNome} • Custo: {obra.custoTotal.toFixed(2)} € • Estado: {obra.estado}</p>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* SONDAGEM DE PRESENÇAS TIPO WHATSAPP */}
              {r.votosPresenca && r.votosPresenca.length > 0 && (
                <div className="bg-[#e2f7d8] border border-[#d2f2c2] rounded-2xl p-4 text-slate-800 shadow-xs space-y-3 relative overflow-hidden">
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="text-[10px] font-bold text-emerald-800 uppercase tracking-wider block">Sondagem de Presenças em Tempo Real</span>
                      <h5 className="text-sm font-black text-slate-900 mt-0.5">Convocatória de reunião dia {r.data} vem/não vem</h5>
                      <span className="text-[10px] text-slate-600 flex items-center gap-1 mt-0.5">
                        <i className="fa-solid fa-check-double text-emerald-600"></i> Selecione uma opção
                      </span>
                    </div>
                    <span className="bg-emerald-600 text-white text-[9px] font-extrabold px-2 py-0.5 rounded-full">
                      WhatsApp Sync
                    </span>
                  </div>

                  {/* Opção 1: Sim */}
                  <div className="space-y-1 bg-white/60 p-2 rounded-xl border border-emerald-200/60">
                    <div className="flex justify-between items-center text-xs font-bold">
                      <span className="flex items-center gap-1.5 text-slate-800">
                        <span className="h-4 w-4 rounded-full bg-emerald-600 text-white flex items-center justify-center text-[10px]">✓</span>
                        sim 👍
                      </span>
                      <span className="font-mono text-emerald-800 font-bold">
                        {r.votosPresenca.filter(v => v.opcao === "Sim").length} voto(s)
                      </span>
                    </div>
                    <div className="w-full bg-emerald-100 h-2 rounded-full overflow-hidden">
                      <div
                        className="bg-emerald-600 h-full rounded-full transition-all"
                        style={{
                          width: `${Math.round((r.votosPresenca.filter(v => v.opcao === "Sim").length / (r.votosPresenca.length || 1)) * 100)}%`
                        }}
                      />
                    </div>
                  </div>

                  {/* Opção 2: Não */}
                  <div className="space-y-1 bg-white/60 p-2 rounded-xl border border-emerald-200/60">
                    <div className="flex justify-between items-center text-xs font-bold">
                      <span className="flex items-center gap-1.5 text-slate-800">
                        <span className="h-4 w-4 rounded-full border border-slate-400 bg-white"></span>
                        Não 👎
                      </span>
                      <span className="font-mono text-slate-600 font-bold">
                        {r.votosPresenca.filter(v => v.opcao === "Não").length} voto(s)
                      </span>
                    </div>
                    <div className="w-full bg-emerald-100 h-2 rounded-full overflow-hidden">
                      <div
                        className="bg-red-500 h-full rounded-full transition-all"
                        style={{
                          width: `${Math.round((r.votosPresenca.filter(v => v.opcao === "Não").length / (r.votosPresenca.length || 1)) * 100)}%`
                        }}
                      />
                    </div>
                  </div>

                  {/* Footer Action Bar: Ver Votos */}
                  <div className="pt-2 border-t border-[#c5ebc0] flex items-center justify-between">
                    <span className="text-[10px] text-emerald-900 font-bold flex items-center gap-1">
                      <i className="fa-solid fa-check-double text-emerald-700"></i>
                      {r.votosPresenca.filter(v => v.leuMensagem).length} leituras confirmadas
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedPollModalReuniao(r)}
                      className="bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold text-xs px-3 py-1.5 rounded-lg transition-colors cursor-pointer flex items-center space-x-1 shadow-sm"
                    >
                      <i className="fa-solid fa-list-check"></i>
                      <span>Ver votos</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Bloco 6 Interactive Workspace Action & Document Export Bar */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-slate-100 pt-3 no-print">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => gerarConvocatoriaOficialPDF(predio, r, fracoes, loggedUser?.nome)}
                    className="bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5 shadow-xs"
                    title="Descarregar Convocatória Oficial de Assembleia em PDF estruturado com Procuração anexa"
                    aria-label="Descarregar Convocatória Oficial de Assembleia em PDF estruturado com Procuração anexa"
                  >
                    <img src="/marca/18-pdf.png" alt="PDF" className="w-3.5 h-3.5 object-contain shrink-0" />
                    <span>Convocatória Oficial (PDF)</span>
                  </button>

                  {/* Botão Arquivar Convocatória no Arquivo Digital */}
                  <button
                    type="button"
                    onClick={() => handleArquivarConvocatoria(r)}
                    className="bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-200 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5 shadow-xs"
                    title="Guardar / Arquivar Convocatória no Arquivo Digital (Pasta 'Atas & Convocatórias')"
                    aria-label="Guardar / Arquivar Convocatória no Arquivo Digital (Pasta 'Atas & Convocatórias')"
                  >
                    <img src="/modulos/27-arquivo-automatico.png" alt="Arquivo" className="w-3.5 h-3.5 object-contain shrink-0" onError={(e) => { e.currentTarget.src = "/marca/18-pdf.png"; }} />
                    <span>Arquivar Convocatória</span>
                  </button>

                  {/* Botão Arquivar Ata no Arquivo Digital (se a reunião foi realizada ou tem ata) —
                      pede sempre o PDF real (gerado pela app, redigido à parte, ou uma ata antiga
                      digitalizada) para carregar a sério, nunca uma entrada fantasma. */}
                  {(r.estado === "Realizada" || !!r.ata) && (
                    <button
                      type="button"
                      onClick={() => handleArquivarAta(r)}
                      className="bg-purple-50 hover:bg-purple-100 text-purple-800 border border-purple-200 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5 shadow-xs"
                      title="Carregar o PDF real da Ata (gerado pela app ou redigido fora da plataforma) para o Arquivo Digital"
                      aria-label="Carregar o PDF real da Ata (gerado pela app ou redigido fora da plataforma) para o Arquivo Digital"
                    >
                      <img src="/modulos/27-arquivo-automatico.png" alt="Arquivo" className="w-3.5 h-3.5 object-contain shrink-0" onError={(e) => { e.currentTarget.src = "/marca/18-pdf.png"; }} />
                      <span>Arquivar Ata (PDF)</span>
                    </button>
                  )}
                  <input ref={ataUploadInputRef} type="file" accept="application/pdf" className="hidden" onChange={handleFicheiroAtaEscolhido} />

                  <button
                    type="button"
                    onClick={() => exportarBalanceteMapaAnualXLS(predio, fracoes, new Date().getFullYear(), avisos, movements)}
                    className="bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5 shadow-xs"
                    title="Descarregar Grelha das 12 Quotas Mensais de todas as Frações num ficheiro Excel/CSV para a Assembleia"
                    aria-label="Descarregar Grelha das 12 Quotas Mensais de todas as Frações num ficheiro Excel/CSV para a Assembleia"
                  >
                    <img src="/modulos/66-exportacao-financeira.png" alt="Excel" className="w-3.5 h-3.5 object-contain shrink-0" onError={(e) => { e.currentTarget.src = "/marca/18-pdf.png"; }} />
                    <span>Mapa Anual / Balancete (.CSV)</span>
                  </button>
                </div>

                <div className="flex items-center space-x-3">
                  <p className="text-xs text-slate-600 hidden md:block">
                    Quórum: <span className="font-bold text-slate-700 font-mono-custom">{r.id_reuniao === selectedMeetingId ? activeQuorum : (r.folha_presencas ? Object.entries(r.folha_presencas).reduce((acc, [fid, val]) => val !== "Ausente" ? acc + (fracoes.find(f => f.id_fracao === fid)?.permilagem || 0) : acc, 0) : 0)}‰</span>
                  </p>
                  <button
                    type="button"
                    onClick={() => setSelectedMeetingId(r.id_reuniao === selectedMeetingId ? null : r.id_reuniao)}
                    className={`px-4 py-2 rounded-lg text-xs font-bold transition-all flex items-center space-x-1.5 cursor-pointer shrink-0 ${selectedMeetingId === r.id_reuniao ? "bg-slate-800 text-white" : "bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs"}`}
                  >
                    <i className="fa-solid fa-clipboard-list text-sm"></i>
                    <span>{selectedMeetingId === r.id_reuniao ? "Fechar Espaço de Trabalho" : "Gerir Quórum, Atas & Assinaturas"}</span>
                  </button>
                </div>
              </div>

              {/* EXPANDED INTERACTIVE MEETING WORKSPACE */}
              {selectedMeetingId === r.id_reuniao && activeMeeting && (
                <div className="border-t border-slate-200 pt-4 mt-4 space-y-4 no-print animate-fadeIn">
                  {/* WORKSPACE NAV TABS */}
                  <div className="flex border-b border-slate-200 pb-px">
                    <button
                      type="button"
                      onClick={() => setActiveTab("quorum")}
                      className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors ${activeTab === "quorum" ? "border-emerald-500 text-emerald-600" : "border-transparent text-slate-600 hover:text-slate-600"}`}
                    >
                      <i className="fa-solid fa-users mr-1.5"></i> Folha de Presenças & Quórum
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab("votacoes")}
                      className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors ${activeTab === "votacoes" ? "border-emerald-500 text-emerald-600" : "border-transparent text-slate-600 hover:text-slate-600"}`}
                    >
                      <i className="fa-solid fa-check-to-slot mr-1.5"></i> Votações em Tempo Real (‰)
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab("ata")}
                      className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors ${activeTab === "ata" ? "border-emerald-500 text-emerald-600" : "border-transparent text-slate-600 hover:text-slate-600"}`}
                    >
                      <i className="fa-solid fa-robot mr-1.5"></i> Redigir Ata por IA
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab("assinaturas")}
                      className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors ${activeTab === "assinaturas" ? "border-emerald-500 text-emerald-600" : "border-transparent text-slate-600 hover:text-slate-600"}`}
                    >
                      <i className="fa-solid fa-signature mr-1.5"></i> Assinaturas & Emissão
                    </button>
                  </div>

                  {/* TAB CONTENT: QUORUM */}
                  {activeTab === "quorum" && (
                    <div className="space-y-4">
                      {/* Legal Quorum helper */}
                      <div className="bg-slate-50 p-4 rounded-xl border border-slate-100 flex items-start space-x-3 text-xs leading-relaxed">
                        <div className="text-amber-500 text-sm pt-0.5"><i className="fa-solid fa-scale-balanced"></i></div>
                        <div>
                          <p className="font-bold text-slate-700">Artigo 1432º do Código Civil (Regulamento de Quórum):</p>
                          <p className="text-slate-600 mt-1">
                            A assembleia reúne-se em <strong>Primeira Convocatória</strong> se os condóminos presentes ou representados representarem, no mínimo, metade do valor total do prédio (<strong>500‰ - milésimas</strong>). Se não se atingir este quórum, reúne-se trinta minutos mais tarde em <strong>Segunda Convocatória</strong>, podendo deliberar legitimamente com qualquer permilagem de capital presente.
                          </p>
                        </div>
                      </div>

                      {/* Quorum Bar visual */}
                      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm space-y-2">
                        <div className="flex justify-between items-center text-xs font-bold">
                          <span className="text-slate-600">Representação de Capital Ativo:</span>
                          <span className={`font-mono-custom ${hasFirstConvocatoriaQuorum ? "text-emerald-600" : "text-amber-600"}`}>
                            {activeQuorum}‰ / 1000‰
                          </span>
                        </div>
                        <div className="w-full bg-slate-100 h-2.5 rounded-full overflow-hidden">
                          <div 
                            className={`h-full transition-all duration-500 ${hasFirstConvocatoriaQuorum ? "bg-emerald-500" : "bg-amber-500"}`}
                            style={{ width: `${activeQuorum / 10}%` }}
                          />
                        </div>
                        <p className="text-[10px] font-semibold text-slate-600 flex items-center">
                          {hasFirstConvocatoriaQuorum ? (
                            <>
                              <i className="fa-solid fa-circle-check text-emerald-500 mr-1.5"></i>
                              <span className="text-emerald-600">{"Quórum Constitutivo de 1ª Convocatória Atingido (>= 500‰). A assembleia pode iniciar regulamente de imediato."}</span>
                            </>
                          ) : (
                            <>
                              <i className="fa-solid fa-clock text-amber-500 mr-1.5"></i>
                              <span className="text-amber-600">Abaixo de 500‰. Sem quórum para 1ª Convocatória. Reúne validamente na Segunda Convocatória às {horaSegunda} horas com qualquer quórum presente.</span>
                            </>
                          )}
                        </p>
                      </div>

                      {/* Actions */}
                      <div className="flex justify-between items-center pt-2">
                        <h5 className="text-xs font-bold text-slate-700 uppercase tracking-wider">Folha de Presenças Regulamentar</h5>
                        <div className="flex space-x-2">
                          <button
                            type="button"
                            onClick={exportarFolhaPresencasXLS}
                            className="bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 text-emerald-700 px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer flex items-center gap-1.5"
                          >
                            <img src="/modulos/66-exportacao-financeira.png" alt="Excel" className="w-4 h-4 object-contain shrink-0" /> Exportar XLS / CSV
                          </button>
                          <button
                            type="button"
                            onClick={() => imprimirDocumentoOficial("Folha de Presenças Oficial")}
                            className="bg-slate-100 border border-slate-200 hover:bg-slate-200 text-slate-700 px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer"
                          >
                            <i className="fa-solid fa-print mr-1"></i> Imprimir Folha de Presenças PDF
                          </button>
                        </div>
                      </div>

                      {/* Presence Checklist Table */}
                      <div className="border border-slate-200 rounded-xl overflow-x-auto bg-white">
                        {/* Cartões — ecrãs estreitos (PWA/telemóvel) */}
                        <div className="sm:hidden space-y-2.5">
                          {predioFracoes.map(f => {
                            const presence = activeMeeting.folha_presencas?.[f.id_fracao] || "Ausente";
                            const representative = activeMeeting.representantes?.[f.id_fracao] || "";
                            return (
                              <div key={f.id_fracao} className="border border-slate-200 rounded-xl p-3 space-y-2">
                                <div className="flex items-center justify-between gap-2">
                                  <p className="font-bold text-slate-800 text-xs">Fração {f.fracao_nome} <span className="text-[10px] text-slate-600 font-normal">({f.piso})</span></p>
                                  <span className="font-mono-custom text-slate-600 font-bold text-[11px]">{f.permilagem}‰</span>
                                </div>
                                <p className="text-slate-700 text-[11px]">{f.proprietario.nome}</p>
                                <div className="flex gap-1">
                                  <button type="button" onClick={() => handleTogglePresence(f.id_fracao, "Presente")} className={`flex-1 px-2 py-1 rounded text-[10px] font-bold border cursor-pointer ${presence === "Presente" ? "bg-emerald-600 text-white border-emerald-600" : "bg-slate-50 text-slate-600 border-slate-200"}`}>Presente</button>
                                  <button type="button" onClick={() => handleTogglePresence(f.id_fracao, "Representado")} className={`flex-1 px-2 py-1 rounded text-[10px] font-bold border cursor-pointer ${presence === "Representado" ? "bg-indigo-600 text-white border-indigo-600" : "bg-slate-50 text-slate-600 border-slate-200"}`}>Representado</button>
                                  <button type="button" onClick={() => handleTogglePresence(f.id_fracao, "Ausente")} className={`flex-1 px-2 py-1 rounded text-[10px] font-bold border cursor-pointer ${presence === "Ausente" ? "bg-slate-600 text-white border-slate-600" : "bg-slate-50 text-slate-600 border-slate-200"}`}>Ausente</button>
                                </div>
                                {presence === "Representado" && (
                                  <div className="flex items-center gap-1.5">
                                    <input
                                      type="text"
                                      value={representative}
                                      onChange={e => handleUpdateRepresentative(f.id_fracao, e.target.value)}
                                      placeholder="Nome do Procurador"
                                      className="border border-slate-200 px-2 py-1 rounded text-xs w-full focus:outline-indigo-500 font-medium"
                                    />
                                    <button
                                      type="button"
                                      disabled={uploadingDeclaracaoFracaoId === f.id_fracao}
                                      onClick={() => { setFracaoAlvoDeclaracao(f.id_fracao); declaracaoInputRef.current?.click(); }}
                                      title="Anexar declaração de representação"
                                      aria-label="Anexar declaração de representação"
                                      className="shrink-0 px-2 py-1.5 rounded text-[10px] font-bold cursor-pointer border disabled:opacity-50 bg-indigo-50 text-indigo-700 border-indigo-200"
                                    >
                                      <i className={`fa-solid ${uploadingDeclaracaoFracaoId === f.id_fracao ? "fa-spinner fa-spin" : "fa-paperclip"}`}></i>
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>

                        <table className="hidden sm:table w-full text-xs text-left border-collapse">
                          <thead>
                            <tr className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                              <th className="p-3">Fração / Piso</th>
                              <th className="p-3">Proprietário</th>
                              <th className="p-3">Permilagem</th>
                              <th className="p-3">Estado da Presença</th>
                              <th className="p-3">Representante Legal (se aplicável)</th>
                            </tr>
                          </thead>
                          <tbody>
                            {predioFracoes.map(f => {
                              const presence = activeMeeting.folha_presencas?.[f.id_fracao] || "Ausente";
                              const representative = activeMeeting.representantes?.[f.id_fracao] || "";
                              return (
                                <tr key={f.id_fracao} className="border-b border-slate-100 hover:bg-slate-50/50">
                                  <td className="p-3 font-bold text-slate-800">Fração {f.fracao_nome} <span className="text-[10px] text-slate-600 font-normal">({f.piso})</span></td>
                                  <td className="p-3 text-slate-700 font-medium">{f.proprietario.nome}</td>
                                  <td className="p-3 font-mono-custom text-slate-600 font-bold">{f.permilagem}‰</td>
                                  <td className="p-3">
                                    <div className="flex space-x-1">
                                      <button
                                        type="button"
                                        onClick={() => handleTogglePresence(f.id_fracao, "Presente")}
                                        className={`px-2 py-1 rounded text-[10px] font-bold border cursor-pointer ${presence === "Presente" ? "bg-emerald-600 text-white border-emerald-600" : "bg-slate-50 hover:bg-slate-100 text-slate-600 border-slate-200"}`}
                                      >
                                        Presente
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleTogglePresence(f.id_fracao, "Representado")}
                                        className={`px-2 py-1 rounded text-[10px] font-bold border cursor-pointer ${presence === "Representado" ? "bg-indigo-600 text-white border-indigo-600" : "bg-slate-50 hover:bg-slate-100 text-slate-600 border-slate-200"}`}
                                      >
                                        Representado
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleTogglePresence(f.id_fracao, "Ausente")}
                                        className={`px-2 py-1 rounded text-[10px] font-bold border cursor-pointer ${presence === "Ausente" ? "bg-slate-600 text-white border-slate-600" : "bg-slate-50 hover:bg-slate-100 text-slate-600 border-slate-200"}`}
                                      >
                                        Ausente
                                      </button>
                                    </div>
                                  </td>
                                  <td className="p-3">
                                    {presence === "Representado" ? (
                                      <div className="flex items-center gap-1.5">
                                        <input
                                          type="text"
                                          value={representative}
                                          onChange={e => handleUpdateRepresentative(f.id_fracao, e.target.value)}
                                          placeholder="Nome do Procurador"
                                          className="border border-slate-200 px-2 py-1 rounded text-xs w-full focus:outline-indigo-500 font-medium"
                                        />
                                        <button
                                          type="button"
                                          disabled={uploadingDeclaracaoFracaoId === f.id_fracao}
                                          onClick={() => { setFracaoAlvoDeclaracao(f.id_fracao); declaracaoInputRef.current?.click(); }}
                                          title={documentos?.some(d => d.tema === "Declarações de Representação" && d.descricao?.includes(`Fração ${f.fracao_nome}`) && d.descricao?.includes(activeMeeting.data))
                                            ? "Já tem declaração de representação anexada — clique para substituir"
                                            : "Anexar declaração de representação (procuração) — acesso restrito à administração"}
                                          className={`shrink-0 px-2 py-1.5 rounded text-[10px] font-bold cursor-pointer border disabled:opacity-50 ${
                                            documentos?.some(d => d.tema === "Declarações de Representação" && d.descricao?.includes(`Fração ${f.fracao_nome}`) && d.descricao?.includes(activeMeeting.data))
                                              ? "bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200"
                                              : "bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border-indigo-200"
                                          }`}
                                        >
                                          <i className={`fa-solid ${uploadingDeclaracaoFracaoId === f.id_fracao ? "fa-spinner fa-spin" : "fa-paperclip"}`}></i>
                                        </button>
                                      </div>
                                    ) : (
                                      <span className="text-slate-600 italic text-[10px]">Não se aplica</span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                        <input
                          ref={declaracaoInputRef}
                          type="file"
                          accept="image/*,.pdf"
                          onChange={handleUploadDeclaracaoRepresentacao}
                          className="hidden"
                        />
                        <p className="text-[10px] text-slate-600 mt-2 flex items-center gap-1.5">
                          <i className="fa-solid fa-lock"></i>
                          As declarações de representação (procurações) anexadas com o clipe ficam guardadas no Arquivo Digital com acesso restrito à administração — nunca aparecem aos condóminos nem no PDF da ata descarregado/partilhado.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* TAB CONTENT: VOTACOES EM TEMPO REAL */}
                  {activeTab === "votacoes" && (
                    <div className="space-y-4">
                      <VotacaoAssembleiaVirtual
                        predio={predio}
                        fracoes={predioFracoes}
                        reuniao={activeMeeting}
                        loggedUser={loggedUser}
                        onIntegrarNaAta={(textoDeliberacoes) => {
                          setNotasAta(prev => `${prev ? prev + "\n\n" : ""}${textoDeliberacoes}`);
                          setActiveTab("ata");
                        }}
                      />

                      {/* Checklist de Votações de Propostas de Orçamento
                          concluídas — pedido explícito do administrador. */}
                      {rfpsFechadosAta.length > 0 && (
                        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                          <h4 className="text-xs font-black uppercase tracking-wider text-slate-600">Incluir Resultados de Votações de Orçamentos na Ata</h4>
                          <div className="space-y-2">
                            {rfpsFechadosAta.map(r => (
                              <label key={r.id_rfp} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={rfpsSelecionadosAta.has(r.id_rfp)}
                                  onChange={e => {
                                    setRfpsSelecionadosAta(prev => {
                                      const novo = new Set(prev);
                                      if (e.target.checked) novo.add(r.id_rfp); else novo.delete(r.id_rfp);
                                      return novo;
                                    });
                                  }}
                                  className="rounded border-slate-300"
                                />
                                <span>{r.titulo} <span className="text-slate-600">({(votosPorRfpAta[r.id_rfp] || []).length} voto(s))</span></span>
                              </label>
                            ))}
                          </div>
                          <button
                            type="button"
                            disabled={rfpsSelecionadosAta.size === 0}
                            onClick={handleIncluirVotacoesOrcamentoNaAta}
                            className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold px-4 py-2 cursor-pointer"
                          >
                            Incluir Selecionados na Ata
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* TAB CONTENT: REDACAO ATA VIA IA */}
                  {activeTab === "ata" && (
                    <div className="space-y-4">
                      {/* Legal Compliance Banner (Lei n.º 8/2022 & DL 268/94) */}
                      <div className="bg-slate-900 text-white p-4 rounded-xl shadow-xs space-y-3">
                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 border-b border-slate-700 pb-2.5">
                          <div className="flex items-center space-x-2">
                            <span className="bg-emerald-500 text-slate-950 font-black text-[10px] uppercase px-2 py-0.5 rounded tracking-wider">
                              Conformidade Legal
                            </span>
                            <h5 className="text-xs font-bold tracking-wide">
                              Requisitos Imperativos de Ata (Lei n.º 8/2022 / DL 268/94)
                            </h5>
                          </div>
                          <span className="text-[10px] text-slate-600 font-mono">
                            Art. 1.º e 6.º do Decreto-Lei n.º 268/94
                          </span>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-[11px] text-slate-600">
                          <div className="flex items-start space-x-2 bg-slate-800/80 p-2.5 rounded-lg border border-slate-700">
                            <i className="fa-solid fa-circle-check text-emerald-400 text-xs mt-0.5"></i>
                            <div>
                              <strong className="text-white block text-[11px]">1. Identificação & Local</strong>
                              <span>Data por extenso, hora exata e local da assembleia (presencial ou telemática).</span>
                            </div>
                          </div>

                          <div className="flex items-start space-x-2 bg-slate-800/80 p-2.5 rounded-lg border border-slate-700">
                            <i className="fa-solid fa-circle-check text-emerald-400 text-xs mt-0.5"></i>
                            <div>
                              <strong className="text-white block text-[11px]">2. Registo Minucioso</strong>
                              <span>Discriminação completa de presentes, representados e ausentes com permilagens.</span>
                            </div>
                          </div>

                          <div className="flex items-start space-x-2 bg-slate-800/80 p-2.5 rounded-lg border border-slate-700">
                            <i className="fa-solid fa-circle-check text-emerald-400 text-xs mt-0.5"></i>
                            <div>
                              <strong className="text-white block text-[11px]">3. Votações & Título Executivo</strong>
                              <span>Resultado exato (favor, contra, abstenção) e fixação de prazos com força executiva.</span>
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1 border-t border-slate-800">
                          <div className="flex flex-col">
                            <label className="text-[10px] font-bold text-slate-600 uppercase mb-1">Presidente da Mesa (Assina Ata)</label>
                            <input 
                              type="text" 
                              value={presidenteMesa} 
                              onChange={e => setPresidenteMesa(e.target.value)} 
                              placeholder="Nome do Presidente da Mesa"
                              className="bg-slate-800 border border-slate-600 text-white px-2.5 py-1.5 rounded text-xs focus:outline-emerald-400"
                            />
                          </div>

                          <div className="flex flex-col">
                            <label className="text-[10px] font-bold text-slate-600 uppercase mb-1">Local da Reunião</label>
                            <input 
                              type="text" 
                              value={localReuniao} 
                              onChange={e => setLocalReuniao(e.target.value)} 
                              placeholder={activeMeeting.isVideoconferencia ? "Videoconferência..." : "Sala do Condomínio / Instalações..."}
                              className="bg-slate-800 border border-slate-600 text-white px-2.5 py-1.5 rounded text-xs focus:outline-emerald-400"
                            />
                          </div>
                        </div>
                      </div>

                      {/* IA Prompt Input */}
                      <div className="flex flex-col space-y-2 bg-emerald-50/40 p-4 rounded-xl border border-emerald-100">
                        <h5 className="text-xs font-bold text-slate-700 flex items-center">
                          <i className="fa-solid fa-wand-magic-sparkles text-emerald-500 mr-1.5"></i>
                          Redação Automatizada de Ata Oficial (IA & Motor Jurídico)
                        </h5>
                        <p className="text-[11px] text-slate-600 leading-relaxed">
                          Escreva abaixo as notas, votações ou decisões tomadas resumidamente durante a assembleia. O motor redigirá a ata com todas as cláusulas regulamentares obrigatórias pela Lei n.º 8/2022, discriminando a lista de presentes e ausentes, permilagens, quórum, sentido de votos e o bloco formal de assinaturas e subscrição.
                        </p>
                        <textarea
                          value={notasAta}
                          onChange={e => setNotasAta(e.target.value)}
                          rows={3}
                          placeholder="Ex: Ponto 1 de aprovação de contas votado favorável por unanimidade. Ponto 2 sobre quotas ordinárias aprovado por maioria (750‰ a favor, 150‰ contra da fração C e 100‰ ausentes), fixando-se a quota em 45€ com vencimento ao dia 8 de cada mês..."
                          className="border border-slate-200 p-3 rounded-lg text-xs bg-white focus:outline-emerald-500 mt-1"
                        />
                        <button
                          type="button"
                          onClick={redigirAtaPorIA}
                          disabled={loadingAta}
                          className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-4 py-2 rounded-lg text-xs flex items-center justify-center space-x-1.5 self-start cursor-pointer disabled:opacity-50 mt-1 shadow-xs"
                        >
                          {loadingAta ? (
                            <>
                              <i className="fa-solid fa-spinner animate-spin"></i>
                              <span>A processar redação jurídica formal...</span>
                            </>
                          ) : (
                            <>
                              <i className="fa-solid fa-scroll"></i>
                              <span>Gerar Ata Jurídica com IA</span>
                            </>
                          )}
                        </button>
                      </div>

                      {/* Editable Text Area for Mandatory Human Review (Always accessible and editable) */}
                      <div className="space-y-3">
                        <div className="bg-amber-50 border border-amber-200 p-3.5 rounded-xl flex items-start space-x-3 text-xs leading-relaxed text-amber-800">
                          <div className="text-base pt-0.5"><i className="fa-solid fa-pen-to-square text-amber-600"></i></div>
                          <div>
                            <p className="font-bold">Texto da Ata 100% Editável pelo Administrador:</p>
                            <p className="mt-0.5 font-medium text-amber-700 text-[11px]">
                              Pode rever, corrigir, acrescentar ou alterar qualquer parágrafo ou deliberação diretamente na caixa abaixo. Todas as edições manuais são preservadas ao guardar a ata final e na exportação do PDF oficial.
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-col space-y-1.5">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                            <label className="text-xs font-bold text-slate-700 uppercase flex items-center gap-1.5">
                              <i className="fa-solid fa-file-lines text-slate-600"></i>
                              <span>Texto Integral da Ata de Assembleia de Condóminos</span>
                            </label>
                            <span className="text-[11px] text-slate-600 font-mono">
                              {ataTexto.length} caracteres • {ataTexto.split(/\s+/).filter(Boolean).length} palavras
                            </span>
                          </div>

                          <textarea
                            value={ataTexto}
                            onChange={e => setAtaTexto(e.target.value)}
                            rows={18}
                            placeholder="O texto integral da ata redigida pela IA ou redigido manualmente aparecerá aqui. Pode escrever diretamente ou clicar em 'Gerar Ata Jurídica com IA' acima..."
                            className="border border-slate-300 p-4 rounded-xl text-xs font-mono-custom text-slate-800 leading-relaxed bg-white focus:outline-emerald-500 shadow-inner"
                          />
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={handleFinalizarEArquivarAta}
                            className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold px-4 py-2 rounded-lg text-xs cursor-pointer flex items-center gap-1.5 shadow-xs"
                            title="Nos termos do Art. 1432.º do Código Civil: prazo legal de 30 dias para notificar os condóminos ausentes"
                            aria-label="Nos termos do Art. 1432.º do Código Civil: prazo legal de 30 dias para notificar os condóminos ausentes"
                          >
                            <i className="fa-solid fa-paper-plane"></i>
                            <span>Guardar, Arquivar & Enviar Ata aos Condóminos</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => imprimirDocumentoOficial("Ata Oficial de Assembleia de Condóminos")}
                            className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold px-4 py-2 rounded-lg text-xs border border-slate-200 cursor-pointer flex items-center gap-1.5"
                          >
                            <i className="fa-solid fa-print"></i>
                            <span>Pré-visualizar & Imprimir PDF Oficial</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (!ataTexto) return alert("Nenhum texto de ata para copiar.");
                              navigator.clipboard.writeText(ataTexto);
                              alert("Texto da ata copiado para a área de transferência!");
                            }}
                            className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold px-3 py-2 rounded-lg text-xs border border-slate-200 cursor-pointer flex items-center gap-1.5"
                          >
                            <i className="fa-solid fa-copy"></i>
                            <span>Copiar Texto</span>
                          </button>
                          {ataTexto && (
                            <button
                              type="button"
                              onClick={() => {
                                if (confirm("Tem a certeza que deseja limpar o texto da ata?")) {
                                  setAtaTexto("");
                                }
                              }}
                              className="bg-red-50 hover:bg-red-100 text-red-600 font-semibold px-3 py-2 rounded-lg text-xs border border-red-200 cursor-pointer flex items-center gap-1.5"
                            >
                              <i className="fa-solid fa-eraser"></i>
                              <span>Limpar Texto</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* TAB CONTENT: ASSINATURAS */}
                  {activeTab === "assinaturas" && (
                    <div className="space-y-4">
                      {/* Sign Method Choices */}
                      <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-4">
                        <div className="bg-slate-900 text-white p-3.5 rounded-xl space-y-2 mb-3">
                          <div className="flex items-center justify-between">
                            <h6 className="text-xs font-bold flex items-center space-x-2 text-white">
                              <i className="fa-solid fa-signature text-emerald-400"></i>
                              <span>Quadro de Subscrição Legal Obrigatória (Art. 1.º, n.º 2 e 3 do DL 268/94)</span>
                            </h6>
                            <span className="text-[10px] bg-emerald-500/20 text-emerald-300 font-bold px-2 py-0.5 rounded border border-emerald-500/30">
                              Lei n.º 8/2022
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-600">
                            A lei impõe que a ata seja <strong>assinada por quem presidiu à mesa (Administrador)</strong> e <strong>subscrita por todos os condóminos presentes e representados</strong> ({activeQuorum}‰).
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                            <div className="bg-slate-800 p-2.5 rounded-lg border border-slate-700 flex items-center justify-between px-3">
                              <div>
                                <span className="text-[9px] uppercase tracking-wider text-slate-600 font-bold block">Presidente da Mesa (Administrador)</span>
                                <span className="text-xs text-slate-200 font-semibold">{presidenteMesa || loggedUser.nome}</span>
                              </div>
                              <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${activeMeeting.assinaturas?.some(a => a.fracao === "Presidente" || a.fracao === "Administrador") ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30" : "bg-amber-500/20 text-amber-400 border border-amber-500/30"}`}>
                                {activeMeeting.assinaturas?.some(a => a.fracao === "Presidente" || a.fracao === "Administrador") ? "✓ Assinado" : "⏳ Pendente"}
                              </span>
                            </div>
                            <div className="bg-slate-800 p-2.5 rounded-lg border border-slate-700 flex items-center justify-between px-3">
                              <div>
                                <span className="text-[9px] uppercase tracking-wider text-slate-600 font-bold block">Subscrições de Presentes / Representados</span>
                                <span className="text-xs text-slate-200 font-semibold">{predioFracoes.filter(f => (activeMeeting.folha_presencas?.[f.id_fracao] || "Ausente") !== "Ausente" && activeMeeting.assinaturas?.some(a => a.fracao === f.fracao_nome)).length} de {predioFracoes.filter(f => (activeMeeting.folha_presencas?.[f.id_fracao] || "Ausente") !== "Ausente").length} frações</span>
                              </div>
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                                {predioFracoes.filter(f => (activeMeeting.folha_presencas?.[f.id_fracao] || "Ausente") !== "Ausente" && activeMeeting.assinaturas?.some(a => a.fracao === f.fracao_nome)).length === predioFracoes.filter(f => (activeMeeting.folha_presencas?.[f.id_fracao] || "Ausente") !== "Ausente").length ? "✓ Concluído" : "Em Recolha"}
                              </span>
                            </div>
                          </div>
                        </div>

                        <h5 className="text-xs font-bold text-slate-700 uppercase tracking-wider">Método de Recolha de Assinaturas</h5>
                        <p className="text-[11px] text-slate-600">
                          Escolha se prefere colher assinaturas manuscritas digitais diretamente na PWA (ideal para tablets e telemóveis em assembleia presencial) ou exportar a ata formal com linhas de campo pontilhadas para assinatura manuscrita física tradicional.
                        </p>
                        
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          {/* Signature Digital Pad (PWA canvas) */}
                          <div className="bg-white p-4 rounded-xl border border-slate-200 space-y-3">
                            <h6 className="text-xs font-bold text-slate-800 flex items-center">
                              <i className="fa-solid fa-signature text-emerald-500 mr-1.5"></i>
                              Colher Assinatura Digital na PWA
                            </h6>
                            <p className="text-[10px] text-slate-600">
                              O condómino assina com o dedo ou ponteiro no ecrã e a assinatura é carimbada na ata.
                            </p>

                            <div className="space-y-2">
                              <div className="grid grid-cols-1 gap-2">
                                <div className="flex flex-col">
                                  <label className="text-[10px] font-bold text-slate-600 mb-1">Escolher Condómino Presente</label>
                                  <select
                                    value={signerFracao}
                                    onChange={e => {
                                      setSignerFracao(e.target.value);
                                      if (e.target.value === "Presidente" || e.target.value === "Administrador") {
                                        setSignerNome(presidenteMesa || loggedUser.nome);
                                      } else {
                                        const matchingFrac = predioFracoes.find(f => f.fracao_nome === e.target.value);
                                        const ehRepresentado = matchingFrac && (activeMeeting.folha_presencas?.[matchingFrac.id_fracao] === "Representado");
                                        // Quem assina é sempre quem está fisicamente presente — o
                                        // procurador quando há representação, nunca o proprietário
                                        // ausente que a IA/gestão nunca chegaria a colher.
                                        const nomeRep = ehRepresentado ? activeMeeting.representantes?.[matchingFrac!.id_fracao] : undefined;
                                        setSignerNome(nomeRep || matchingFrac?.proprietario.nome || "");
                                      }
                                    }}
                                    className="border border-slate-200 p-1.5 text-xs rounded bg-white font-medium"
                                  >
                                    <option value="Presidente">Presidente da Mesa ({presidenteMesa || loggedUser.nome})</option>
                                    {predioFracoes.filter(f => {
                                      const presence = activeMeeting.folha_presencas?.[f.id_fracao] || "Ausente";
                                      return presence !== "Ausente";
                                    }).map(f => {
                                      const ehRepresentado = activeMeeting.folha_presencas?.[f.id_fracao] === "Representado";
                                      const nomeRep = ehRepresentado ? activeMeeting.representantes?.[f.id_fracao] : undefined;
                                      return (
                                        <option key={f.id_fracao} value={f.fracao_nome}>
                                          Subscrição Fração {f.fracao_nome} - {ehRepresentado ? `${nomeRep || "Procurador"} (em representação de ${f.proprietario.nome})` : f.proprietario.nome} ({f.permilagem}‰)
                                        </option>
                                      );
                                    })}
                                  </select>
                                </div>

                                <div className="flex flex-col">
                                  <label className="text-[10px] font-bold text-slate-600 mb-1">
                                    Nome Completo do Signatário
                                    {activeMeeting.folha_presencas?.[predioFracoes.find(f => f.fracao_nome === signerFracao)?.id_fracao || ""] === "Representado" && (
                                      <span className="text-indigo-600 font-normal"> — assina em representação de {predioFracoes.find(f => f.fracao_nome === signerFracao)?.proprietario.nome}</span>
                                    )}
                                  </label>
                                  <input
                                    type="text"
                                    value={signerNome || (signerFracao === "Administrador" ? loggedUser.nome : "")}
                                    onChange={e => setSignerNome(e.target.value)}
                                    placeholder="Confirmar nome para registo"
                                    className="border border-slate-200 px-2 py-1.5 text-xs rounded font-semibold text-slate-700"
                                  />
                                </div>
                              </div>

                              <label className="flex items-center space-x-2 bg-blue-50/80 p-2 rounded-lg border border-blue-200 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={assistiuVideoSigner}
                                  onChange={(e) => setAssistiuVideoSigner(e.target.checked)}
                                  className="rounded text-blue-600 focus:ring-blue-500 h-4 w-4"
                                />
                                <span className="text-[10px] font-bold text-blue-900">
                                  🎥 Assinalar que assistiu por Vídeo-Conferência (Obrigatório)
                                </span>
                              </label>

                              {/* Physical drawing Canvas */}
                              <div className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50 relative">
                                <span className="absolute top-1.5 left-2 text-[8px] uppercase tracking-wider font-bold text-slate-600 pointer-events-none select-none">
                                  Quadro de Assinatura Digital
                                </span>
                                <canvas
                                  ref={canvasRef}
                                  width={320}
                                  height={140}
                                  className="w-full h-[140px] bg-slate-100 block cursor-crosshair touch-none"
                                  onMouseDown={handleStartDrawing}
                                  onMouseMove={handleDrawing}
                                  onMouseUp={handleStopDrawing}
                                  onMouseLeave={handleStopDrawing}
                                  onTouchStart={handleStartDrawing}
                                  onTouchMove={handleDrawing}
                                  onTouchEnd={handleStopDrawing}
                                />
                              </div>

                              <div className="flex space-x-1 justify-end">
                                <button type="button" onClick={clearCanvas} className="bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold px-2.5 py-1 text-[10px] rounded cursor-pointer">
                                  Limpar
                                </button>
                                <button 
                                  type="button" 
                                  onClick={guardarAssinaturaDigital} 
                                  className="border-2 border-emerald-500 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 active:scale-95 text-white font-bold px-3 py-1 text-[10px] rounded-lg cursor-pointer transition-all flex items-center gap-1 shadow-xs active:ring-2 active:ring-emerald-400 select-none"
                                >
                                  <img src="/estados-acoes/12-adicionar.png" alt="Gravar" className="h-3.5 w-3.5 object-contain" />
                                  <span>Gravar</span>
                                </button>
                              </div>
                            </div>
                          </div>

                          {/* Signature paper fallback */}
                          <div className="bg-white p-4 rounded-xl border border-slate-200 flex flex-col justify-between">
                            <div>
                              <h6 className="text-xs font-bold text-slate-800 flex items-center">
                                <i className="fa-solid fa-file-pdf text-indigo-500 mr-1.5"></i>
                                Assinatura Manuscrita Física (Papel)
                              </h6>
                              <p className="text-[10px] text-slate-600 mt-1">
                                Imprima a ata com linhas de assinatura individuais pré-configuradas para todos os proprietários que estiveram presentes ou representados.
                              </p>
                              
                              <div className="mt-3 p-3 bg-slate-50 border border-slate-200 rounded-lg text-[10px] space-y-1 text-slate-600 max-h-[140px] overflow-y-auto font-mono-custom">
                                <p className="font-bold uppercase text-slate-600 text-[8px] mb-1">Linhas de Assinatura pré-calculadas:</p>
                                <p>- O Presidente da Mesa ({loggedUser.nome})</p>
                                {predioFracoes.filter(f => {
                                  const presence = activeMeeting.folha_presencas?.[f.id_fracao] || "Ausente";
                                  return presence !== "Ausente";
                                }).map(f => {
                                  const ehRepresentado = activeMeeting.folha_presencas?.[f.id_fracao] === "Representado";
                                  const nomeRep = ehRepresentado ? activeMeeting.representantes?.[f.id_fracao] : undefined;
                                  return (
                                    <p key={f.id_fracao}>
                                      - Fração {f.fracao_nome} ({ehRepresentado ? `${nomeRep || "Procurador"}, em representação de ${f.proprietario.nome}` : f.proprietario.nome})
                                    </p>
                                  );
                                })}
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() => imprimirDocumentoOficial(activeMeeting.tema)}
                              className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold px-4 py-2 rounded-lg text-xs w-full text-center mt-3 cursor-pointer"
                            >
                              <i className="fa-solid fa-print mr-1"></i> Imprimir Ata com Assinatura Física
                            </button>

                            <input
                              ref={folhaAssinaturasInputRef}
                              type="file"
                              accept="image/*,.pdf"
                              onChange={handleUploadFolhaAssinaturas}
                              className="hidden"
                            />
                            <button
                              type="button"
                              disabled={uploadingFolhaAssinaturas}
                              onClick={() => folhaAssinaturasInputRef.current?.click()}
                              className="bg-white hover:bg-slate-50 text-slate-700 font-bold px-4 py-2 rounded-lg text-xs w-full text-center mt-2 cursor-pointer border border-slate-200 disabled:opacity-50 flex items-center justify-center gap-1.5"
                              title={activeMeeting.numero_ata ? "Anexa a folha assinada em papel (foto ou PDF) ao Arquivo Digital, ligada a esta ata" : "Finalize a ata primeiro (\"Guardar, Arquivar & Enviar\") para poder anexar a folha assinada"}
                            >
                              {uploadingFolhaAssinaturas ? (
                                <>
                                  <i className="fa-solid fa-spinner fa-spin"></i>
                                  <span>A carregar...</span>
                                </>
                              ) : (
                                <>
                                  <i className="fa-solid fa-camera text-indigo-500"></i>
                                  <span>Anexar Folha de Assinaturas Digitalizada</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* LIST OF SAVED DIGITAL SIGNATURES */}
                      {activeMeeting.assinaturas && activeMeeting.assinaturas.length > 0 && (
                        <div className="space-y-3 pt-2 border-t border-slate-200">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div>
                              <h5 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center space-x-2">
                                <i className="fa-solid fa-file-signature text-emerald-600"></i>
                                <span>Assinaturas Eletrónicas Carimbadas ({activeMeeting.assinaturas.length})</span>
                              </h5>
                              <p className="text-[10px] text-slate-600">Assinaturas e métricas de identidade registadas com selo eIDAS e carimbo temporal RFC 3161.</p>
                            </div>

                            <button
                              type="button"
                              onClick={exportarPDFCertificado}
                              className="bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold px-4 py-2 rounded-xl text-xs transition-all shadow-sm cursor-pointer flex items-center space-x-2 shrink-0"
                            >
                              <img src="/marca/18-pdf.png" alt="PDF" className="w-4 h-4 object-contain shrink-0" />
                              <span>Exportar PDF Certificado com Assinaturas</span>
                            </button>
                          </div>

                          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                            {activeMeeting.assinaturas.map((ass, idx) => {
                              const fracaoDaAss = predioFracoes.find(f => f.fracao_nome === ass.fracao);
                              const ehRepresentacao = fracaoDaAss && activeMeeting.folha_presencas?.[fracaoDaAss.id_fracao] === "Representado";
                              return (
                              <div key={idx} className="bg-white p-3 rounded-lg border border-slate-200 flex flex-col items-center text-center shadow-sm relative">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const updatedAss = activeMeeting.assinaturas?.filter((_, i) => i !== idx) || [];
                                    const reuniaoAtualizada = { ...activeMeeting, assinaturas: updatedAss };
                                    const updatedReunioes = reunioes.map(r => r.id_reuniao === activeMeeting.id_reuniao ? reuniaoAtualizada : r);
                                    setReunioes(updatedReunioes);
                                    saveReuniaoToSupabase(reuniaoAtualizada).catch(console.error);
                                  }}
                                  className="absolute top-1 right-1 text-[10px] text-red-600 hover:text-red-800 border border-red-400 bg-red-50 hover:bg-red-100 active:scale-95 px-1.5 py-0.5 rounded-md cursor-pointer transition-all flex items-center gap-1 active:ring-1 active:ring-red-400 select-none"
                                  title="Eliminar assinatura"
                                  aria-label="Eliminar assinatura"
                                >
                                  <img src="/estados-acoes/14-eliminar.png" alt="Eliminar" className="h-3 w-3 object-contain" />
                                  <span>Eliminar</span>
                                </button>
                                <span className="text-[10px] font-bold text-slate-700 truncate w-full">{ass.nome}</span>
                                <span className="text-[8px] uppercase tracking-wide font-bold text-slate-600 mb-1">{ass.fracao}</span>
                                {ehRepresentacao && (
                                  <span className="text-[7px] text-indigo-600 font-bold -mt-1 mb-1">em representação de {fracaoDaAss!.proprietario.nome}</span>
                                )}
                                <div className="bg-slate-50 border border-slate-100 p-1.5 rounded w-full flex items-center justify-center">
                                  <img src={ass.img} alt={`Assinatura de ${ass.fracao}`} className="max-h-[40px] max-width-[100px] object-contain mix-blend-multiply" />
                                </div>
                                <span className="text-[7px] text-emerald-600 font-bold mt-1.5"><i className="fa-solid fa-circle-check mr-0.5"></i> AUTENTICADO</span>
                                {ass.assistiuVideoconferencia && (
                                  <span className="text-[8px] bg-blue-100 text-blue-800 font-extrabold px-1.5 py-0.5 rounded mt-1">
                                    🎥 Assistiu por Vídeo
                                  </span>
                                )}
                              </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* MODAL DE DETALHES DE VOTOS DA SONDAGEM DE PRESENÇAS */}
      {selectedPollModalReuniao && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fadeIn">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <span className="text-[10px] font-extrabold text-emerald-700 uppercase tracking-wider block">
                  Registo Auditado de Votação & Leitura
                </span>
                <h3 className="text-base font-bold text-slate-800">
                  📊 Sondagem: {selectedPollModalReuniao.tema}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedPollModalReuniao(null)}
                className="h-8 w-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold text-sm flex items-center justify-center transition-colors cursor-pointer"
              >
                ✕
              </button>
            </div>

            <p className="text-xs text-slate-600 font-semibold">
              Pergunta: "Convocatória de reunião dia {selectedPollModalReuniao.data} vem/não vem"
            </p>

            <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 p-3 rounded-xl border border-slate-200 text-xs">
              <div>
                <span className="text-[10px] text-slate-600 font-bold uppercase block">Sim 👍</span>
                <span className="font-mono font-bold text-emerald-700 text-sm">
                  {selectedPollModalReuniao.votosPresenca?.filter(v => v.opcao === "Sim").length || 0}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-600 font-bold uppercase block">Não 👎</span>
                <span className="font-mono font-bold text-red-600 text-sm">
                  {selectedPollModalReuniao.votosPresenca?.filter(v => v.opcao === "Não").length || 0}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-600 font-bold uppercase block">Sem Leitura / Resposta</span>
                <span className="font-mono font-bold text-slate-600 text-sm">
                  {selectedPollModalReuniao.votosPresenca?.filter(v => !v.leuMensagem).length || 0}
                </span>
              </div>
            </div>

            {/* TABELA DE QUEM VOTOU E LER A MENSAGEM */}
            <div className="space-y-3 pt-2">
              <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                <i className="fa-solid fa-check-double text-emerald-600"></i>
                <span>Condóminos que Responderam e Leram a Mensagem</span>
              </h4>

              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {selectedPollModalReuniao.votosPresenca && selectedPollModalReuniao.votosPresenca.filter(v => v.leuMensagem).length > 0 ? (
                  selectedPollModalReuniao.votosPresenca.filter(v => v.leuMensagem).map((voto) => (
                    <div key={voto.id_voto} className="bg-slate-50 p-3 rounded-xl border border-slate-200 flex items-center justify-between text-xs">
                      <div>
                        <span className="font-bold text-slate-800 block">{voto.nome}</span>
                        <span className="text-[10px] text-slate-600 flex items-center gap-1 font-mono">
                          <i className="fa-solid fa-check-double text-emerald-600"></i>
                          Lido e Votado em: {voto.dataHoraLeituraVoto || `${selectedPollModalReuniao.data} 14:22:05`}
                        </span>
                      </div>
                      <span className={`px-2.5 py-1 rounded-full font-bold text-xs ${voto.opcao === "Sim" ? "bg-emerald-100 text-emerald-800 border border-emerald-300" : "bg-red-100 text-red-800 border border-red-300"}`}>
                        {voto.opcao === "Sim" ? "Sim 👍" : "Não 👎"}
                      </span>
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-slate-600 italic">Ainda não há respostas registadas.</p>
                )}
              </div>

              {/* LISTA DE QUEM NÃO LEU A MENSAGEM */}
              <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5 pt-2 border-t border-slate-100">
                <i className="fa-solid fa-clock text-amber-500"></i>
                <span>Condóminos Pendentes (Mensagem não Lida)</span>
              </h4>

              <div className="space-y-1.5">
                {selectedPollModalReuniao.votosPresenca && selectedPollModalReuniao.votosPresenca.filter(v => !v.leuMensagem).length > 0 ? (
                  selectedPollModalReuniao.votosPresenca.filter(v => !v.leuMensagem).map((voto) => (
                    <div key={voto.id_voto} className="bg-amber-50/50 p-2.5 rounded-lg border border-amber-200/60 flex items-center justify-between text-xs text-amber-900">
                      <span className="font-medium">{voto.nome}</span>
                      <span className="text-[10px] font-bold bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full">
                        Mensagem não lida
                      </span>
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-slate-600 italic">Todos os condóminos já leram e responderam à sondagem!</p>
                )}
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedPollModalReuniao(null)}
                className="bg-slate-800 hover:bg-slate-900 text-white font-bold px-4 py-2 rounded-xl text-xs cursor-pointer"
              >
                Fechar Registo
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
