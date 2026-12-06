export interface Patrimonio {
  tem_elevador: boolean;
  num_elevadores: number;
  tem_garagem: boolean;
  tem_piscina: boolean;
  tem_sala_comum: boolean;
  tem_arrecadacoes_comuns: boolean;
  tem_jardins: boolean;
  tem_churrasqueira: boolean;
  tem_terraco: boolean;
  tem_ginasio: boolean;
  tem_spa: boolean;
  tem_wc_piscina?: boolean;
  // Estruturas fora da lista fixa acima (ex: "Central de gás", "Pátio
  // interior") — pedido explícito do administrador: "a estrutura do prédio
  // tem de ser editável... poder adicionar outras estruturas".
  outras_estruturas?: string[];
  regulamento?: {
    silencio: string;
    animais: string;
    obras: string;
    estacionamento: string;
    lixo: string;
    areasComuns: string;
  };
  regulamento_aprovado?: boolean;
  assinatura_admin_base64?: string;
}

export interface ChaveItem {
  id_chave: string;
  id_predio: string;
  area_nome: string;
  local?: string;
  codigo_chave: string;
  quantidade: number;
  no_claviculario: boolean;
  status?: "disponivel" | "entregue" | "devolvida" | "perdida" | string;
  responsavel?: string;
  data_entrega?: string | null;
  data_devolucao?: string | null;
  num_chaveiro?: string;
  local_sugerido?: string;
  observacoes?: string;
}

export interface Predio {
  id_predio: string;
  nome: string | null;
  morada_linha1: string;
  morada_linha2: string | null;
  num_porta: string;
  letra_porta: string | null;
  codigo_postal: string;
  localidade: string;
  nif: string;
  patrimonio: Patrimonio;
  foto?: string | null;
  iban?: string | null;
  email?: string | null; // E-mail oficial do prédio/condomínio (pré-definido para Autoresponder e IA)
  email_condominio?: string | null;
  autoresponder_ativo?: boolean;
  autoresponder_modo?: "confirmacao_previa" | "totalmente_autonomo";
  pisos?: number;
  elevadores?: number;
  garagens?: number;
  notificacoes_config?: {
    notif_ocorrencia?: boolean;
    notif_financeiro?: boolean;
    notif_vistorias?: boolean;
    notif_canal_email?: boolean;
    notif_canal_push?: boolean;
  };
  // Data oficial de início da gestão deste prédio (definida no Assistente de
  // Arranque Inicial) — usada pelo cron mensal para nunca emitir quotas de
  // meses anteriores a este arranque, mesmo que o orçamento já esteja
  // configurado. Não é uma coluna dedicada na BD, vai dentro de "patrimonio"
  // (jsonb), tal como já acontece com orcamento_anual.
  data_inicio_gestao?: string | null;
  // Contactos de piquete/emergência editáveis pelo administrador — mostrados
  // ao condómino em Portal/PWA → Serviços do Condomínio → Emergência.
  // Coluna própria (jsonb), não dentro de "patrimonio". Antes de existir
  // esta coluna, estes contactos eram sempre uma lista fixa no código
  // (números de exemplo, nunca reais).
  contactos_emergencia?: { servico: string; num: string; desc: string }[] | null;
}

export interface Conta {
  id_conta: string;
  id_predio: string;
  banco: string;
  iban: string;
  tipo: string;
  saldo: number;
  balcao?: string;
  morada_balcao?: string;
  contacto_banco?: string;
  gestor_contas?: string;
  email_gestor?: string;
  is_principal?: boolean;
}

// Adenda/revisão ao orçamento anual — permite registar que a partir de uma
// certa data passa a vigorar um novo valor (ex: revisão aprovada em
// assembleia a meio do ano), sem perder o histórico do valor anterior. O
// valor efetivamente em vigor é sempre o da revisão mais recente cuja
// data_vigencia já tenha passado.
export interface RevisaoOrcamento {
  id_revisao: string;
  id_predio: string;
  valor: number;
  data_vigencia: string;
  aprovado_em_assembleia: boolean;
  motivo?: string;
  // Liga a revisão à ata REAL (Reuniao.ata/numero_ata) que a aprovou, em vez
  // de o motivo ser só texto livre digitado à mão — evita inconsistências
  // entre a data/nº de ata referida aqui e a ata realmente emitida.
  id_reuniao_ata?: string;
  created_at?: string;
}

// Rubrica individual de despesa fixa dentro de um orçamento previsional (ver
// OrcamentoPrevisional) — ex: {categoria: "Elevadores (contrato)", valor_anual: 1600}.
export interface RubricaDespesaPrevista {
  categoria: string;
  valor_anual: number;
}

// Orçamento previsional de um exercício futuro — o "rascunho justificativo"
// que antecede a RevisaoOrcamento formal: discrimina a receita prevista
// (quota + FCR), as despesas fixas previstas rubrica a rubrica, o fundo de
// maneio para despesas variáveis/esporádicas e o FCR previsto, para
// apresentar aos condóminos em assembleia antes de aprovar o valor final.
export interface OrcamentoPrevisional {
  id_orcamento: string;
  id_predio: string;
  ano_exercicio: number;
  receita_prevista: number;
  despesas_fixas: RubricaDespesaPrevista[];
  fundo_maneio_previsto: number;
  fcr_previsto: number;
  percentagem_fcr: number;
  observacoes?: string;
  estado: "rascunho" | "aprovado_assembleia";
  id_reuniao_ata?: string;
  created_at?: string;
}

// Referência de contrato/cliente com este fornecedor (ex: "Número da ADC" de
// um débito direto de eletricidade/água/gás) — necessário para cruzar
// automaticamente movimentos bancários com o fornecedor certo quando o IBAN
// do credor é partilhado por milhares de clientes (ex: todos os clientes da
// mesma utility têm o mesmo IBAN de cobrança, só a referência/ADC identifica
// o contrato específico deste condomínio).
export interface ReferenciaContratoFornecedor {
  referencia: string;
  descricao?: string;
}

export interface Fornecedor {
  id_fornecedor: string;
  id_predio: string;
  nome: string;
  nif: string;
  iban?: string;
  categoria: string;
  morada?: string;
  contacto?: string;
  pessoa_contacto?: string;
  telemovel_direto?: string;
  email_contacto?: string;
  data_nascimento?: string;
  perfis_pwa?: ("LIMPEZAS" | "TECNICO" | "JURIDICO" | "AUDITOR" | "CONTABILISTA")[];
  pwa_acesso_enviado?: boolean;
  pwa_password_provisoria?: string;
  foto?: string | null;
  referencias_contrato?: ReferenciaContratoFornecedor[];
  // Palavras-chave para reconhecer automaticamente movimentos deste
  // fornecedor pela descrição, quando não há IBAN nem referência de
  // contrato fiável — caso típico de custos bancários (ex: "imposto de
  // selo", "comissão", "custos de transferência" associados ao banco).
  palavras_chave?: string[];
}

// Dívida/fatura a um fornecedor ainda por pagar — permite lançar um passivo
// real (ex: fatura recebida mas não paga) sem precisar de já ter saído
// dinheiro de nenhuma conta. Contratos de valor avultado costumam ser pagos
// em tranches, por isso uma dívida pode ter vários pagamentos parciais
// (ver PagamentoDivida) até ficar liquidada — cada tranche gera o seu
// próprio Movimento de despesa real e pode sair de uma conta bancária
// diferente das restantes tranches da mesma dívida.
export interface DividaFornecedor {
  id_divida: string;
  id_predio: string;
  id_fornecedor?: string;
  fornecedor_nome: string;
  descricao: string;
  categoria?: string;
  valor: number;
  data_emissao?: string;
  data_vencimento?: string;
  estado: "Pendente" | "Paga Parcialmente" | "Paga";
  // Soma de todas as tranches já pagas (ver PagamentoDivida) — mantido
  // sincronizado a cada pagamento para não ter de somar o livro de
  // pagamentos sempre que se quer saber o saldo em dívida.
  valor_pago?: number;
  // Dados da última tranche paga, mantidos por compatibilidade com quem só
  // precise de um resumo rápido — o histórico completo está em
  // PagamentoDivida.
  data_pagamento?: string;
  id_conta_pagamento?: string;
  id_movimento_pagamento?: string;
  documento_anexo?: string;
}

// Um pagamento em tranche de uma DividaFornecedor. Cada tranche gera o seu
// próprio Movimento de despesa e debita a conta bancária escolhida nessa
// tranche especificamente — permite pagar a mesma dívida a partir de contas
// diferentes em momentos diferentes.
export interface PagamentoDivida {
  id_pagamento: string;
  id_divida: string;
  id_predio: string;
  id_fornecedor?: string;
  valor: number;
  data: string;
  id_conta: string;
  id_movimento?: string;
  observacoes?: string;
}

export interface Proprietario {
  id_proprietario?: string;
  id_predio?: string;
  id_fracao?: string;
  fracao_nome?: string;
  nome: string;
  nif: string;
  email: string;
  tlm: string;
  iban?: string;
  titular_conta?: string;
  entidade_bancaria?: string;
  // Contas bancárias adicionais (para além da principal acima) — permite
  // registar mais do que um IBAN por proprietário, para cruzamento na
  // conciliação (ex: transferência feita a partir de uma conta conjunta ou
  // de um cônjuge).
  contas_bancarias_adicionais?: { titular: string; iban: string; entidade_bancaria?: string }[];
  morada_alternativa?: string | null;
  foto?: string | null;
  data_nascimento?: string;
  administrador_interno?: string;
  notificacao_preferencial?: string;
  referencia_br23e?: string;
  // Data a partir da qual este proprietário assume a responsabilidade pela
  // fração (compra/transferência de propriedade) — pode ser anterior ao dia
  // em que o registo foi feito no sistema (ex: venda em julho, só registada
  // em outubro). Sem isto não havia forma de corrigir a atribuição de
  // quotas/avisos já emitidos nesse intervalo ao proprietário certo.
  data_inicio_responsabilidade?: string;
}

export interface Inquilino {
  nome: string;
  email: string;
  tlm: string;
  nif: string;
  data_nascimento?: string;
  foto?: string | null;
}

export interface Fracao {
  id_fracao: string;
  id_predio: string;
  fracao_nome: string;
  piso: string;
  permilagem: number;
  tipologia: string;
  tipo_access: string;
  tem_garagem_spot: boolean;
  tem_arrecadacao_box: boolean;
  is_arrendada: boolean;
  administrador_interno: string;
  notificacao_preferencial: string;
  referencia_br23e?: string;
  proprietario: Proprietario;
  proprietarios_adicionais?: Proprietario[];
  // Histórico de proprietários anteriores — preenchido automaticamente ao
  // "Transferir Propriedade" em vez de o formulário de edição simplesmente
  // substituir os dados do proprietário atual, o que apagava para sempre
  // o registo de quem era o proprietário antes.
  historico_proprietarios?: {
    proprietario: Proprietario;
    data_inicio?: string;
    data_fim: string;
    motivo?: string;
  }[];
  inquilino: Inquilino | null;
  seguradora?: string;
  apolice_num?: string;
  apolice_validade?: string;
  apolice_doc?: string;
  solicitacao_email_incendio?: boolean;
}

export interface Aviso {
  id_aviso: string;
  id_predio: string;
  id_fracao: string;
  tipo: string;
  data: string;
  vencimento: string;
  descricao: string;
  valor: number; // total (quota ordinária + fundo de reserva, quando aplicável)
  estado: string; // "Pendente" | "Paga Parcialmente" | "Paga"
  id_movimento?: string;
  id_conta?: string;
  // Soma do que já foi recebido deste aviso — permite registar pagamentos
  // parciais (ex: condómino deve 600€, paga 250€ agora e o resto depois),
  // em vez de "Marcar Pago" só suportar tudo-ou-nada.
  valor_pago?: number;
  valor_fundo_reserva?: number; // parcela do FCR dentro do valor total, para a nota/recibo discriminar as duas rubricas no mesmo documento
  // "Fotografia" do proprietário no momento da emissão — sem isto, reabrir
  // um aviso/recibo antigo depois de uma transferência de propriedade
  // mostrava sempre o nome do proprietário ATUAL da fração, reescrevendo
  // silenciosamente a história de quem devia esse documento na altura.
  proprietario_nome?: string;
  proprietario_nif?: string;
  // Ligação real a uma Obra Extraordinária adjudicada, quando este aviso é
  // uma quota extraordinária lançada para a financiar — antes o formulário
  // de Quotas Extraordinárias só tinha um campo de texto livre, sem ligação
  // nenhuma à obra e ao fornecedor já adjudicados.
  id_obra?: string;
}

export interface Movimento {
  id_mov: string;
  id_predio: string;
  id_conta: string;
  data: string;
  tipo: string;
  valor: number;
  descricao: string;
  categoria: string;
  fotos?: string[];
  estado?: string;
  is_movimento_cego?: boolean;
  id_fracao?: string;
  metodo_pagamento?: string;
  referencia_recibo?: string;
  id_fornecedor?: string;
  // Fatura/comprovativo anexado automaticamente pelo reconhecimento de
  // email (ver server/lib/inboundProcessor.js) — distinto de "fotos"
  // (anexos adicionados manualmente pelo administrador).
  comprovativo_url?: string;
  // De onde este movimento nasceu — "extrato_bancario_email_inbound" já
  // teve o saldo da conta ajustado no momento da criação (é um extrato
  // bancário real); "email_inbound" é só uma fatura reconhecida, nunca
  // ajustou nenhum saldo (o dinheiro só sai mesmo quando a dívida
  // associada for paga). Sem distinguir os dois, "Regularizar" um
  // Movimento Cego arriscava ajustar o saldo a dobrar (extrato) ou
  // prematuramente (fatura só por email, sem confirmação bancária real).
  origem?: string;
  // Código da conta do Plano de Contas SNC (ver src/lib/classificacaoSNC.ts)
  // atribuído automaticamente no momento do lançamento (saveMovimentoToSupabase
  // e server/lib/inboundProcessor.js), não só calculado depois numa vista de
  // leitura. Pode ser substituído manualmente pelo administrador.
  codigo_conta_snc?: string;
}

export interface ReuniaoAssinatura {
  nome: string;
  fracao?: string;
  img: string; // Base64 data url of signature
  assistiuVideoconferencia?: boolean;
  dataHora?: string;
}

export interface ReuniaoVotoPresenca {
  id_voto: string;
  id_fracao?: string;
  nome: string;
  opcao: "Sim" | "Não" | "Adiar";
  dataHoraLeituraVoto: string;
  leuMensagem: boolean;
}

export interface Reuniao {
  id_reuniao: string;
  id_predio: string;
  data: string;
  hora: string;
  local_reuniao?: string;
  tema: string;
  ordens_trabalho: string;
  estado: string;
  isVideoconferencia?: boolean;
  linkVideoconferencia?: string;
  plataformaVideoconferencia?: string; // "Google Meet" | "Microsoft Teams" | "Zoom" | "Outro"
  sondagemPresencasId?: string;
  votosPresenca?: ReuniaoVotoPresenca[];
  ata?: string; // Generated official meeting minutes text
  notas_ata?: string; // Simple user-provided discussion notes
  numero_ata?: string; // Número atribuído à ata quando finalizada e enviada
  folha_presencas?: { [fracaoId: string]: "Presente" | "Ausente" | "Representado" };
  representantes?: { [fracaoId: string]: string }; // Map of fraction ID to proxy representative name
  assinaturas?: ReuniaoAssinatura[];
  // Liga a convocatória/ata a Obra(s) Extraordinária(s) reais discutidas
  // como ponto de trabalho — antes não havia nenhuma ligação entre uma
  // reunião e as obras/orçamentos que estava a aprovar.
  id_obras_relacionadas?: string[];
}

export interface DocumentoVersao {
  id_versao: string;
  versao: number;
  data_upload: string;
  tamanho: string;
  descricao_alteracao: string;
  carregado_por: string;
}

export interface Documento {
  id_doc: string;
  id_predio: string;
  nome: string;
  tipo: string;
  data_upload: string;
  tamanho: string;
  categoria?: string;
  descricao?: string;
  visibilidade?: "Público" | "Administração";
  autor?: string;
  versao_atual?: number;
  versoes?: DocumentoVersao[];
  tema?: string;
  ano?: string;
  sub_pasta?: string;
  fornecedor?: string;
  arquivado?: boolean;
  data_arquivamento?: string;
  tipo_arquivo?: "documento" | "fotografia";
  url_foto?: string;
  relevancia_perfis?: ("ADMIN" | "EMPRESA_GESTORA" | "USER" | "INQUILINO" | "TECNICO" | "LIMPEZAS" | "JURIDICO" | "AUDITOR" | "CONTABILISTA")[];
  /** Caminho no Supabase Storage (bucket "documentos") — só existe em documentos gerados pelo backend */
  caminho?: string;
  // id_fracao a que o documento pertence (ex: notas de cobrança, boas-vindas,
  // seguros de fração) — quando preenchido, é um documento PESSOAL de uma
  // fração específica e só deve ser visível a essa fração + à administração,
  // nunca a todos os condóminos do prédio. Quando vazio/undefined, é um
  // documento do prédio em geral (atas, regulamentos, etc), visível a todos.
  fracao?: string;
}

export interface OcorrenciaFoto {
  name: string;
  preview: string;
  size: string;
}

export interface Ocorrencia {
  id_ocorr: string;
  id_predio: string;
  id_fracao: string;
  descricao: string;
  data: string;
  estado: string;
  medidas_tomadas: string;
  fotos: OcorrenciaFoto[];
  categoria?: string; // e.g. "Canalização", "Eletricidade", "Elevadores", "Infiltrações", "Estrutura", "Serralharia", "Limpeza", "Segurança", "Outros"
  tecnico_atribuido?: string; // Name of assigned technician/company
  classificacao?: string; // e.g. "manutencao" | "intervencao" | "obra"
}

export interface LoggedUser {
  nome: string;
  email: string;
  role: "ADMIN" | "GESTOR" | "EMPRESA_GESTORA" | "USER" | "INQUILINO" | "COPROPRIETARIO" | "TECNICO" | "LIMPEZAS" | "JURIDICO" | "AUDITOR" | "CONTABILISTA";
  // Fração associada a este login — vem do profiles.fracao definido no
  // convite (ver api/admin.js atualizarPerfil). Sem isto, um coproprietário
  // ou inquilino que iniciasse sessão não tinha forma fiável de a app saber
  // a que fração pertence (só se procurava por email do proprietário
  // principal, nunca coproprietários/inquilino).
  id_fracao?: string;
  id_predio?: string;
}

export interface Reserva {
  id_reserva: string;
  id_predio: string;
  id_fracao: string;
  area_comum: string; // "Ginásio" | "Spa" | "Salão de Festas" | "Churrasqueira" | "Piscina"
  data: string; // DD-MM-YYYY
  hora_inicio: string; // HH:MM
  hora_fim: string; // HH:MM
  responsavel: string;
  num_pessoas: number;
  estado?: "Pendente" | "Aprovado" | "Rejeitado";
  servicos_adicionais?: string[];
}

export interface CapacidadeLimite {
  area_comum: string;
  limite: number;
}

export interface GestorCarteira {
  id_gestor: string;
  nome: string;
  tlm: string;
  email: string;
  predios_atribuidos: string[]; // IDs dos prédios atribuídos
  perfil: "GESTOR" | "ADMIN"; // "GESTOR" (Gestor de Condomínio) ou "ADMIN" (Administrador Oficial)
  status_acesso: "ATIVO" | "PENDENTE_PRIMEIRO_ACESSO";
  password_provisoria?: string;
  email_boas_vindas_enviado?: boolean;
  data_atribuicao?: string;
  foto?: string;
}

export interface EmpresaGestoraConfig {
  nome_empresa: string;
  nif: string;
  email_corporativo: string;
  telefone: string;
  website?: string;
  logo?: string;
  cor_branding?: string;
  // Configurações estratégicas do Autoresponder e IA
  email_autoresponder_principal: "EMPRESA" | "CONDOMINIO";
  email_gestao_ia: "EMPRESA" | "CONDOMINIO";
  gestores: GestorCarteira[];
}

export interface AuditLogEntry {
  id_log: string;
  id_predio: string;
  usuario: string;
  email: string;
  role: string;
  data_hora: string;
  seccao: string;
  descricao: string;
  valores_anteriores?: string;
  valores_posteriores?: string;
  dispositivo?: string;
  ip?: string;
  status?: string;
}

// ----------------------------------------------------------------------------
// 1. EXTRACTO BANCÁRIO & CONCILIAÇÃO INTELIGENTE (OFX / CSV)
// ----------------------------------------------------------------------------
export interface ExtratoTransacao {
  id_transacao: string;
  data: string;
  tipo: "CREDITO" | "DEBITO";
  valor: number;
  descricao: string;
  ordenante?: string;
  documento_ref?: string;
  banco_origem?: string;
  fracao_sugerida_id?: string | null;
  fracao_sugerida_nome?: string | null;
  confianca_percent: number;
  motivo_correspondencia?: string;
  avisos_pendentes_ids: string[];
  estado_conciliacao: "PENDENTE" | "CONCILIADO" | "IGNORADO";
  recibo_gerado_id?: string;
}

// ----------------------------------------------------------------------------
// 2. RECIBOS OFICIAIS DE QUITAÇÃO COM NUMERAÇÃO SEQUENCIAL
// ----------------------------------------------------------------------------
export interface ReciboQuitacao {
  id_recibo: string; // Ex: REC-2026/0014
  numero_sequencial: number;
  ano: number;
  id_predio: string;
  id_fracao: string;
  nome_condomino: string;
  nif_condomino: string;
  morada_condomino?: string;
  fracao_nome: string;
  permilagem: number;
  data_emissao: string;
  data_pagamento: string;
  metodo_pagamento: "Transferência Bancária" | "Débito Direto" | "Multibanco / MB Way" | "Numerário / Cheque";
  valor_total: number;
  rubricas: {
    descricao: string;
    valor: number;
    tipo: "Quota Ordinária" | "Fundo Comum de Reserva" | "Quota Extraordinária" | "Outro";
  }[];
  iban_predio: string;
  codigo_verificacao_hash: string;
  emitido_por: string;
  tipoDocumento?: "recibo" | "nota_cobranca";
  adminSignatureBase64?: string;
  adminNome?: string;
}

// ----------------------------------------------------------------------------
// 3. AGENDADOR DE LEMBRETES & COBRANÇAS PERIÓDICAS (CRON JOBS)
// ----------------------------------------------------------------------------
export interface CronJobConfig {
  id_job: string;
  id_predio: string;
  titulo: string;
  tipo: "EMISSAO_MENSAL_QUOTAS" | "LEMBRETE_CORDIAL_VENCIMENTO" | "AVISO_MORA_INCUMPRIMENTO" | "FELICITACOES_ANIVERSARIO" | "VISTORIA_PERIODICA";
  frequencia_cron: string; // Ex: "0 8 1 * *" (Todo dia 1 às 08:00)
  descricao_legivel: string;
  ativo: boolean;
  dias_offset?: number; // Ex: 3 dias antes do vencimento
  hora_execucao: string; // Ex: "08:30"
  dia_mes?: number; // Ex: 1 ou 8 ou 15
  enviar_email: boolean;
  enviar_push_pwa: boolean;
  incluir_nota_cobranca_pdf: boolean;
  ultima_execucao?: string;
  proxima_execucao?: string;
  ultimo_status?: "SUCESSO" | "ALERTA" | "ERRO";
  historico_execucoes?: {
    id: string;
    data_hora: string;
    sucesso: boolean;
    itens_processados: number;
    emails_enviados: number;
    detalhes: string;
  }[];
}

// ----------------------------------------------------------------------------
// 4. ASSEMBLEIA VIRTUAL: PONTOS DE VOTAÇÃO EM TEMPO REAL POR PERMILAGEM
// ----------------------------------------------------------------------------
export interface PontoVotacaoAssembleia {
  id_ponto: string;
  id_reuniao: string;
  ordem?: number;
  numero_ordem?: number;
  titulo: string;
  descricao: string;
  tipo_maioria?: "MAIORIA_SIMPLES" | "MAIORIA_QUALIFICADA_2_3" | "UNANIMIDADE";
  tipo_maioria_requerida?: "SIMPLES" | "DOIS_TERCOS" | "UNANIMIDADE"; // 500‰, 667‰ ou 1000‰
  estado?: "ABERTA" | "EM_VOTACAO" | "CONCLUIDA";
  estado_votacao?: "NAO_INICIADA" | "EM_CURSO" | "ENCERRADA";
  votos?: {
    id_fracao: string;
    fracao_nome: string;
    proprietario: string;
    permilagem: number;
    voto: "FAVOR" | "CONTRA" | "ABSTENCAO";
    data_hora: string;
    canal: "PWA_ONLINE" | "PRESENCIAL";
  }[];
  total_favor_permilagem?: number;
  total_contra_permilagem?: number;
  total_abstencao_permilagem?: number;
  aprovado?: boolean;
  deliberacao_texto?: string;
  votos_fracoes?: {
    [id_fracao: string]: {
      sentido_voto: "A_FAVOR" | "CONTRA" | "ABSTENCAO";
      permilagem: number;
      fracao_nome: string;
      votante_nome: string;
      data_hora: string;
      ip_origem?: string;
    };
  };
  resultado_apurado?: {
    total_permilagem_presente: number;
    permilagem_a_favor: number;
    permilagem_contra: number;
    permilagem_abstencao: number;
    percentagem_a_favor_dos_presentes: number;
    aprovado: boolean;
    quorun_atingido: boolean;
    deliberacao_texto: string;
  };
}

// ----------------------------------------------------------------------------
// 5. PROCESSOS JURÍDICOS & CONSTITUIÇÃO DO DOSSIÊ DE PROVAS (ARQUIVO JUDICIAL)
// ----------------------------------------------------------------------------
export type TipoProvaJuridica = 
  | "RECIBO_RECECAO_CARTA_AR" 
  | "PRINT_CONVERSA_WHATSAPP" 
  | "PRINT_EMAIL_COMUNICACAO" 
  | "FOTOGRAFIA_DANO_INFRACAO" 
  | "ATA_ASSEMBLEIA_TITULO_EXECUTIVO" 
  | "EXTRATO_CONTA_CORRENTE_DIVIDA" 
  | "CERTIDAO_REGISTO_PREDIAL" 
  | "OUTRO_COMPROVATIVO";

export interface ProcessoProva {
  id_prova: string;
  id_processo: string;
  tipo: TipoProvaJuridica;
  titulo: string;
  descricao?: string;
  data_documento: string;
  data_adicao: string;
  numero_documento_ordem: number; // Doc. 1, Doc. 2, Doc. 3 para tribunal
  ficheiro_nome: string;
  tamanho: string;
  tipo_ficheiro: "imagem" | "pdf" | "documento";
  url_preview?: string; // Data URL or Image URL
  codigo_rastreio_ctt?: string; // Para avisos de receção CTT
  data_entrega_ctt?: string;
  destinatario?: string;
  observacoes_juridicas?: string;
  arquivado_no_arquivo_digital?: boolean;
  tipo_documento_outro?: string; // Identificação manual do tipo, quando tipo === "OUTRO_COMPROVATIVO" e o documento não se enquadra nos tipos pré-definidos
}

export interface ProcessoJuridico {
  id_processo: string; // Ex: PROC-2026/001-JUR
  id_predio: string;
  id_fracao: string;
  fracao_nome: string;
  nome_reu: string;
  nif_reu: string;
  tipo_processo: "FALTA_PAGAMENTO_QUOTAS" | "OBRAS_NAO_AUTORIZADAS" | "DANOS_PARTES_COMUNS" | "INCUMPRIMENTO_REGULAMENTO" | "INFILTRACOES_RESPONSABILIDADE" | "OUTRO_LITIGIO";
  titulo_processo: string;
  descricao_resumo: string;
  valor_divida_capital: number;
  valor_juros_mora: number;
  taxa_juros: number;
  custas_processuais_estimadas: number;
  // Despesas avulsas do processo (declarações pedidas, cartas registadas
  // CTT, custos de tribunal além da taxa de justiça, etc.) — editáveis e
  // elimináveis, somadas ao valor_total_pedido.
  despesas_extra?: { id: string; descricao: string; valor: number; data: string }[];
  valor_total_pedido: number;
  tribunal_competente: string; // Ex: "Julgado de Paz de Lisboa" | "Balcão Nacional de Injunções (BNI)" | "Tribunal Judicial da Comarca"
  fase_processual: "PRE_CONTENCIOSO_NOTIFICACAO" | "INJUNCAO_BNI" | "ACAO_EXECUTIVA" | "JULGADO_PAZ" | "ACORDO_PAGAMENTO" | "CONCLUIDO_EXTINTO";
  // Número atribuído pelo tribunal/balcão depois de o processo dar entrada
  // (diferente do id_processo interno, que é só a numeração própria da
  // administração) — só costuma existir a partir do momento em que o
  // processo é efetivamente submetido.
  numero_processo_tribunal?: string;
  // Data em que o processo deu entrada no tribunal/balcão (YYYY-MM-DD) —
  // diferente de data_abertura, que é quando o processo foi criado no
  // sistema pela administração (pode ser bem antes da entrada formal).
  data_entrada_tribunal?: string;
  // Resultado/decisão final do tribunal (sentença, despacho de arquivamento,
  // acordo homologado, etc.), preenchido quando o processo é concluído.
  decisao_tribunal?: string;
  data_abertura: string;
  data_ultima_atualizacao: string;
  mandatario_responsavel: string; // Advogado / Solicitador / Administrador
  provas: ProcessoProva[];
  historico_tramitacao: {
    id_fase: string;
    data_hora: string;
    fase: string;
    descricao: string;
    responsavel: string;
  }[];
  pasta_arquivo_digital_nome?: string;
  // Arquivado = sai da lista principal da Área Jurídica (Dossiês Judiciais),
  // mas continua consultável em "Ver Arquivados", com opção de Restaurar e
  // de continuar a Editar — nunca fica bloqueado nem é apagado. Mesmo
  // padrão de RequestForProposal.arquivado.
  arquivado?: boolean;
  data_arquivamento?: string;
}

// ----------------------------------------------------------------------------
// 5-B. GESTÃO DE CORRESPONDÊNCIA CTT (Minutas e Correspondência)
// ----------------------------------------------------------------------------
export interface CorrespondenciaAnexo {
  id_anexo: string;
  tipo: "comprovativo_envio" | "registo_ctt" | "aviso_rececao" | "fatura" | "documento_recebido" | "resposta";
  nome: string;
  url: string;
  data_upload: string;
}

export interface Correspondencia {
  id_corresp: string;
  id_predio: string;
  direcao: "Enviada" | "Recebida";
  assunto: string;
  conteudo: string;
  destinatario_nome?: string;
  destinatario_morada?: string;
  remetente_nome?: string;
  id_fracao?: string;
  tipo_envio?: "Correio Simples" | "Correio Registado" | "Registado com AR" | "Email" | "Em Mão";
  numero_registo_ctt?: string;
  estado: "Rascunho" | "Enviada" | "Entregue" | "Devolvida" | "Recebida" | "Respondida";
  data_criacao: string;
  data_envio?: string;
  data_entrega?: string;
  data_resposta?: string;
  resposta_texto?: string;
  anexos: CorrespondenciaAnexo[];
  id_processo_juridico?: string;
  custo?: number;
  id_movimento?: string;
  autor?: string;
}

// ----------------------------------------------------------------------------
// 6. GESTÃO DE SINISTROS & APÓLICES DE SEGURO (ART. 1429.º C. CIVIL)
// ----------------------------------------------------------------------------
export interface SinistroSeguro {
  id_sinistro: string;
  id_predio: string;
  id_fracao?: string; // Opcional se for em partes comuns
  fracao_nome?: string;
  tipo_sinistro: "INUNDACAO_AGUA" | "INCENDIO" | "TEMPESTADE_TELHADO" | "DANOS_ELETRICOS" | "RESPONSABILIDADE_CIVIL" | "OUTRO";
  data_ocorrencia: string;
  data_participacao: string;
  seguradora: string;
  num_apolice: string;
  num_processo_sinistro: string;
  perito_nome?: string;
  perito_contacto?: string;
  data_peritagem?: string;
  descricao_danos: string;
  valor_estimado_danos: number;
  valor_indemnizacao_aprovado?: number;
  franquia_aplicavel?: number;
  estado: "PARTICIPADO" | "PERITAGEM_AGENDADA" | "AGUARDA_RELATORIO" | "INDEMNIZACAO_APROVADA" | "REPARACAO_EM_CURSO" | "CONCLUIDO_PAGO" | "RECUSADO";
  fotos?: string[];
  relatorios_pdf?: string[];
  observacoes?: string;
}

// ----------------------------------------------------------------------------
// SEGURO OBRIGATÓRIO DE FRAÇÕES (seguros_fracoes) & PARTES COMUNS (seguros_partes_comuns)
// ----------------------------------------------------------------------------
// Um único "documento_url" só guardava a última apólice carregada,
// substituindo sempre a anterior — não havia como manter a apólice (com as
// coberturas) arquivada ao mesmo tempo que as faturas de renovação de anos
// seguintes. Passa a ser uma lista, cada entrada com o seu próprio tipo.
export interface DocumentoSeguroAnexo {
  nome: string;
  url: string; // data URI (base64) do PDF/imagem, mesmo padrão já usado em Movimento.fotos
  tipo: "Apólice" | "Fatura de Renovação" | "Fatura de Pagamento" | "Outro";
  data_upload: string; // YYYY-MM-DD
}

export interface SeguroFracao {
  id: string; // UUID ou ID único
  fracao_id: string;
  seguradora: string;
  apolice_numero: string;
  apolice_validade: string | null; // YYYY-MM-DD, ou null enquanto por confirmar
  tipo_cobertura?: string; // 'Incêndio e Multirriscos', 'Incêndio Simples', etc.
  capital_seguro?: number;
  documento_url?: string; // último documento carregado — mantido por compatibilidade com leituras antigas
  documentos_anexos?: DocumentoSeguroAnexo[];
  estado_validacao: "Pendente" | "Valido" | "Expirado" | "Recusado";
  // Quem submeteu este seguro — distingue, na fila de aprovação do
  // administrador, o que entrou por iniciativa do condómino (fica sempre
  // "Pendente" até ser revisto) do que o administrador já carregou
  // diretamente.
  submetido_por?: "admin" | "condomino";
  criado_em?: string;
  atualizado_em?: string;
}

export interface SeguroPartesComuns {
  id: string; // UUID ou ID único
  condominio_id: string;
  seguradora: string;
  apolice_numero: string;
  apolice_validade: string | null; // YYYY-MM-DD, ou null enquanto por confirmar
  tomador_seguro?: string;
  capital_seguro_edificio?: number;
  franquia?: number;
  contacto_mediador?: string;
  documento_url?: string; // último documento carregado — mantido por compatibilidade com leituras antigas
  documentos_anexos?: DocumentoSeguroAnexo[];
  estado: "Pendente" | "Ativo" | "Expirado" | "Cancelado";
  criado_em?: string;
  atualizado_em?: string;
}

// ----------------------------------------------------------------------------
// 8. FILA & LOG DE ENVIOS PROGRAMADOS (SCHEDULER DASHBOARD)
// ----------------------------------------------------------------------------
export interface EnvioProgramadoItem {
  id_envio: string;
  id_predio: string;
  id_fracao: string;
  fracao_nome: string;
  destinatario_nome: string;
  destinatario_email: string;
  destinatario_push_id?: string;
  tipo_envio: "NOTA_COBRANCA_DIA_25" | "LEMBRETE_CORDIAL_DIA_05" | "AVISO_MORA_DIA_16" | "RECIBO_QUITACAO" | "COMUNICADO_GERAL";
  data_programada: string; // Ex: "2026-08-25 08:00" ou "2026-09-05 10:00"
  montante: number;
  referencia_fracao: string;
  prazo_limite_texto: string; // Ex: "Liquidação até dia 08 de Setembro de 2026"
  canais: {
    email: boolean;
    push_pwa: boolean;
    pdf_anexo: boolean;
  };
  estado: "AGENDADO" | "EM_FILA" | "ENVIADO_SUCESSO" | "PAUSADO_MANUAL" | "ERRO";
  data_envio_real?: string;
  mensagem_preview: string;
}

// ----------------------------------------------------------------------------
// 9. MURAL DIGITAL DE AVISOS & RESERVA DE ESPAÇOS COMUNS
// ----------------------------------------------------------------------------
export interface MuralAviso {
  id_aviso_mural: string;
  id_predio: string;
  titulo: string;
  conteudo: string;
  autor: string;
  tipo: "INFORMATIVO" | "OBRAS" | "REUNIAO" | "URGENTE" | "PERDIDOS_ACHADOS";
  data_publicacao: string;
  data_expiracao?: string;
  fixado_topo: boolean;
  anexos_fotos?: string[];
  reacoes_gostos: number;
}

export interface ReservaEspacoComum {
  id_reserva: string;
  id_predio: string;
  id_fracao: string;
  fracao_nome: string;
  solicitante_nome: string;
  espaco: "SALAO_CONDOMINIO" | "CHURRASQUEIRA" | "TERRACO_COMUM" | "GINASIO" | "PISCINA" | "ZONA_JARDIM";
  data_evento: string;
  hora_inicio: string;
  hora_fim: string;
  finalidade: string;
  num_pessoas_estimado: number;
  caucao_paga: boolean;
  valor_caucao?: number;
  termo_responsabilidade_aceite: boolean;
  estado: "PENDENTE_APROVACAO" | "CONFIRMADA" | "RECUSADA" | "CONCLUIDA";
}

export interface RespostaIAPendente {
  id: string;
  id_predio: string;
  id_fracao?: string | null;
  destinatario_email: string;
  destinatario_nome?: string | null;
  assunto: string;
  mensagem_html: string;
  categoria?: string | null;
  from_address?: string | null;
  reply_to?: string | null;
  anexos?: { filename: string; path?: string; url?: string }[];
  estado: "PENDENTE" | "ENVIADA" | "REJEITADA";
  criado_em: string;
  resolvido_em?: string | null;
}

export interface Comunicado {
  id_comunicado: string;
  id_predio: string;
  titulo: string;
  mensagem: string;
  urgencia: "normal" | "urgente";
  autor_nome?: string;
  total_destinatarios?: number;
  total_enviados?: number;
  created_at?: string;
}

export interface MensagemConversa {
  id_mensagem: string;
  id_conversa: string;
  autor: "condomino" | "administracao";
  texto: string;
  created_at?: string;
  anexo_url?: string;
  anexo_tipo?: "foto" | "documento" | "audio";
  anexo_nome?: string;
  // Transcrição automática por IA de uma nota de voz (anexo_tipo "audio")
  // — pedido explícito: plataforma inclusiva, um condómino surdo/com
  // dificuldade auditiva tem assim uma alternativa em texto, sem depender
  // de ouvir o áudio.
  anexo_transcricao?: string;
  lida?: boolean;
}

export interface ConversaCondomino {
  id_conversa: string;
  id_predio: string;
  id_fracao: string;
  proprietario_nome?: string;
  assunto?: string;
  estado: "pendente" | "arquivada";
  created_at?: string;
  updated_at?: string;
  mensagens?: MensagemConversa[];
}

export interface Sondagem {
  id_sondagem: string;
  id_predio: string;
  pergunta: string;
  opcoes: string[];
  estado: "ativa" | "fechada";
  data_fecho?: string;
  created_at?: string;
  votos?: VotoSondagem[];
}

export interface VotoSondagem {
  id_voto: string;
  id_sondagem: string;
  id_fracao: string;
  opcao_escolhida: string;
  permilagem?: number;
  created_at?: string;
}

export interface Questionario {
  id_questionario: string;
  id_predio: string;
  titulo: string;
  descricao?: string;
  estado: "ativo" | "encerrado";
  created_at?: string;
  respostas?: RespostaQuestionario[];
}

export interface RespostaQuestionario {
  id_resposta: string;
  id_questionario: string;
  id_fracao: string;
  resposta_texto?: string;
  classificacao?: number;
  created_at?: string;
}

// Concursos de Obras (RFP) e Propostas — movidos de PortalOrcamentos.tsx
// (antes só locais a esse ficheiro) para serem usados também pela votação
// de condóminos (PortalCondomino.tsx / PWACondominoView.tsx) e pela
// inclusão de resultados na ata (GestaoAssembleias.tsx).
export interface RequestForProposal {
  id_rfp: string;
  id_predio: string;
  titulo: string;
  categoria: string;
  estimativa: number;
  data_publicacao: string;
  data_limite: string;
  descricao: string;
  estado: "Aberto" | "Adjudicado" | "Terminado" | "Cancelado";
  fornecedor_adjudicado?: string;
  // Um concurso adjudicado passa logo a arquivado (o próprio ato de
  // adjudicar já é o fecho definitivo); "Terminado" é o fecho manual sem
  // adjudicação (ex: nenhuma proposta serviu) e pode ser arquivado à parte
  // com o botão "Arquivar". Arquivado = sai da lista principal, mas
  // continua consultável em "Ver Arquivados".
  arquivado?: boolean;
  // Votação consultiva dos condóminos — o administrador continua a
  // decidir a adjudicação (handleAdjudicarProposta), a votação só informa
  // essa decisão e fica registada/auditável.
  publicado_para_votacao?: boolean;
  votacao_data_fecho?: string;
  votacao_fechada?: boolean;
}

export interface Proposal {
  id_proposal: string;
  id_rfp: string;
  nome_empresa: string;
  nif: string;
  email: string;
  contacto: string;
  valor: number;
  prazo_dias: number;
  garantia_anos: number;
  descricao_tecnica: string;
  ficheiro_nome: string;
  ficheiro_caminho?: string;
  data_submissao: string;
  // Vários anexos por proposta (proposta comercial, fichas técnicas,
  // seguros, certificações) — em vez de um único ficheiro.
  anexos?: { nome: string; caminho: string }[];
  // Aprovar ou rejeitar cada proposta individualmente, em vez de a única
  // decisão possível ser adjudicar o concurso inteiro.
  estado?: "Pendente" | "Aprovada" | "Rejeitada" | "Não Selecionada";
  motivo_rejeicao?: string;
  // Preenchidos quando aprovada: para onde foi a obra/intervenção real
  // criada, e se vai ser paga a partir do Fundo de Reserva Comum.
  destino_obra?: "obra_extraordinaria" | "intervencao";
  usa_fundo_reserva?: boolean;
  id_obra_criada?: string;
  // Contrato de adjudicação (documento assinado) anexado depois de
  // aprovada — lido por IA (/api/ai?acao=reconhecer-contrato-adjudicacao)
  // para confirmar se os termos assinados (valor, prazo, garantia) batem
  // certo com os da proposta aprovada, ou alertar se houver divergência.
  contrato_adjudicacao?: {
    nome: string;
    caminho: string;
    data_upload: string;
    empresa_extraida?: string;
    valor_extraido?: number;
    prazo_dias_extraido?: number;
    garantia_anos_extraido?: number;
    resumo_ia?: string;
  };
}

// Voto de uma fração numa proposta publicada para votação — 1 linha por
// fração/concurso (substituível enquanto a votação estiver aberta), mesmo
// padrão relacional de VotoSondagem (nunca JSON-blob), para ficar
// diretamente auditável e consultável "quem votou o quê".
export interface VotoProposta {
  id_voto: string;
  id_rfp: string;
  id_fracao: string;
  id_proposal: string;
  created_at?: string;
}


