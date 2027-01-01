import { jsPDF } from "jspdf";
import { Predio, GestorCarteira, Fracao, Reuniao, Fornecedor, Aviso, Proprietario, Conta } from "./types";
import { 
  LOGO_HORIZONTAL_BASE64, 
  WATERMARK_BASE64, 
  getLogoHorizontalBase64, 
  getWatermarkBase64 
} from "./assets/logoBase64";
import { BIRTHDAY_WATERMARK_BASE64 } from "./assets/birthdayWatermarkBase64";

// Helper to draw subtle background watermark on PDF pages
export function addPdfWatermark(doc: jsPDF) {
  try {
    const wm = (typeof window !== "undefined" && (window as any).__WATERMARK_B64) || WATERMARK_BASE64;
    if (wm && wm.length > 50) {
      try {
        const gState = (doc as any).GState ? new (doc as any).GState({ opacity: 0.08 }) : null;
        if (gState) (doc as any).setGState(gState);
        doc.addImage(wm, "PNG", 45, 65, 120, 120);
        if (gState) {
          const resetState = new (doc as any).GState({ opacity: 1.0 });
          (doc as any).setGState(resetState);
        }
      } catch (e) {
        doc.addImage(wm, "PNG", 45, 65, 120, 120);
      }
    }
  } catch (err) {
    console.warn("Watermark render notice:", err);
  }
}

// Helper to draw top-centered CondoManager AI horizontal logo in dark pill container with building name
export function addPdfHeaderWithLogo(doc: jsPDF, buildingName?: string): number {
  addPdfWatermark(doc);
  try {
    const logo = (typeof window !== "undefined" && (window as any).__LOGO_B64) || LOGO_HORIZONTAL_BASE64;
    if (logo && logo.length > 100) {
      doc.addImage(logo, "PNG", 70, 7, 70, 16);
    } else {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(14);
      doc.setTextColor(15, 23, 42);
      doc.text("CONDOMANAGER AI", 105, 16, { align: "center" });
    }
  } catch (e) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    doc.setTextColor(15, 23, 42);
    doc.text("CONDOMANAGER AI", 105, 16, { align: "center" });
  }

  if (buildingName) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(51, 65, 85);
    const text = buildingName.toUpperCase().startsWith("CONDOMÍNIO") 
      ? buildingName 
      : `CONDOMÍNIO ${buildingName.toUpperCase()}`;
    doc.text(text, 105, 27, { align: "center" });
    return 32;
  }

  return 28; // Return Y start position for document content
}

// Mês de referência real de uma quota (vencimento, não a data de emissão)
// — avisos retroativos (emissão em atraso de vários meses) são todos
// emitidos no mesmo dia, por isso "data" nunca serve para os separar por
// mês; o mês real está sempre em "vencimento" (dia 8 do mês de referência).
export const mesReferenciaAviso = (a: Aviso): Date => new Date(a.vencimento || a.data);

// Dívidas avulsas de "administração anterior" (sem 1 mês certo) não devem
// ser contadas como se fossem a quota de um mês específico.
export const ehDividaAvulsaAnterior = (a: Aviso): boolean =>
  /administra[cç][aã]o anterior/i.test(a.descricao || "") && a.estado !== "Pago";

export function contarMesesReais(avisosList: Aviso[]): number {
  return avisosList.reduce((total, a) => {
    const match = String(a.descricao || "").match(/(\d+)\s*mes(?:es)?\s*[x×]/i);
    return total + (match ? parseInt(match[1], 10) : 1);
  }, 0);
}

/**
 * Avisos pendentes "reais" de uma fração — fonte única partilhada entre o
 * Mapa de Pagamentos e os relatórios de dívida/incumprimento, para nunca
 * mais mostrarem valores diferentes para a mesma fração. Deduplica o caso
 * em que um mês já pago por antecipação (estado "Pago") coexiste com a
 * emissão mensal regular do mesmo mês ainda "Pendente": sem isto, o mesmo
 * mês era contado duas vezes como dívida mesmo já estando pago.
 */
export function getPendentesReaisDaFracao(avisosList: Aviso[], id_fracao: string): Aviso[] {
  const avisosFracao = avisosList.filter(a => a.id_fracao === id_fracao);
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
      // do mesmo mês é que está duplicada. Confirmado por auditoria: um
      // pagamento parcial (GestaoMovimentos.tsx → handleRegistarPagamentoParcial)
      // divide o aviso original num "Pago" (valor recebido) + um "Pendente"
      // com a descrição a terminar em "saldo em dívida após pagamento
      // parcial de X€ em DD-MM-AAAA" — sem esta exceção, esse saldo
      // remanescente era descartado como se fosse o duplicado do mês já
      // pago, fazendo desaparecer dívida real (caso real: Fração G perdia
      // 91.48€ de uma quota extraordinária genuinamente em dívida).
      reais.push(...pendentesDoMes.filter(a =>
        String(a.descricao || "").startsWith("Diferença de Quota") ||
        /saldo em d[ií]vida ap[óo]s pagamento parcial/i.test(a.descricao || "")
      ));
    } else {
      reais.push(...pendentesDoMes);
    }
  });
  return reais;
}

export function getFracaoDividaPorTipo(avisosList: Aviso[], id_fracao: string): { ordinaria: number; extraordinaria: number; total: number } {
  const pendentes = getPendentesReaisDaFracao(avisosList, id_fracao);
  let ordinaria = 0;
  let extraordinaria = 0;
  pendentes.forEach(a => {
    const valorPend = Number(a.valor) - (Number(a.valor_pago) || 0);
    if (String(a.tipo || "").includes("Extraordinária")) extraordinaria += valorPend;
    else ordinaria += valorPend;
  });
  return { ordinaria, extraordinaria, total: ordinaria + extraordinaria };
}

export function getFracaoBalance(avisosList: Aviso[], id_fracao: string): number {
  const totalPend = getPendentesReaisDaFracao(avisosList, id_fracao).reduce((acc, a) => acc + (Number(a.valor) - (Number(a.valor_pago) || 0)), 0);
  return totalPend === 0 ? 0 : -totalPend;
}

/**
 * Interpreta um valor monetário escrito à mão, aceitando tanto a
 * convenção PT-PT (milhares com ".", decimais com ",") como a EN-US
 * (milhares com ",", decimais com "."), e ainda o caso ambíguo de só um
 * separador solto — decide se é milhar ou decimal pelo número de dígitos
 * a seguir a esse separador (3 dígitos = milhar; 1-2 dígitos = decimal).
 *
 * Existe porque um <input type="number"> nativo aceita "10,458" como
 * "10.458" (três casas decimais) sem avisar visivelmente — e só rejeita
 * no submit, com um erro nativo do browser que não explica a confusão
 * real: quem escreveu "10,458" quase de certeza quis dizer dez mil
 * quatrocentos e cinquenta e oito euros, não dez euros e 458 milésimos.
 */
export function parseValorMonetario(raw: string): number {
  let s = (raw || "").trim().replace(/[€\s]/g, "");
  if (!s) return 0;

  const hasComma = s.includes(",");
  const hasDot = s.includes(".");

  if (hasComma && hasDot) {
    // O separador que aparece por último é o decimal.
    if (s.lastIndexOf(",") > s.lastIndexOf(".")) {
      s = s.replace(/\./g, "").replace(",", ".");
    } else {
      s = s.replace(/,/g, "");
    }
  } else if (hasComma) {
    const depoisVirgula = s.split(",")[1] || "";
    s = depoisVirgula.length === 3 ? s.replace(",", "") : s.replace(",", ".");
  } else if (hasDot) {
    const partes = s.split(".");
    const depoisPonto = partes[partes.length - 1] || "";
    if (partes.length === 2 && depoisPonto.length === 3) {
      s = s.replace(".", "");
    }
  }

  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}

/**
 * Se uma conta bancária deve contar como Fundo de Reserva (FCR) nos
 * indicadores do painel e no ecrã de Fundo de Reserva. "Finalidade da
 * Conta" em GestaoContas.tsx é um dropdown fixo de 4 valores exatos — por
 * isso a comparação é exata, não por substring solta.
 *
 * Corrigido um bug real: PainelControlo.tsx usava antes o regex
 * /reserva|poupan|prazo|fcr/i, que apanhava QUALQUER conta cujo tipo
 * contivesse "poupan" — incluindo "Poupança Intervenções & Obras", uma
 * finalidade distinta e deliberadamente separada do Fundo de Reserva
 * legal. Isso fazia o cartão "Fundo de Reserva" do painel mostrar o saldo
 * dessa conta (que ia ficando negativo à medida que se pagavam dívidas a
 * fornecedores a partir dela), dando a falsa impressão de que essas
 * dívidas estavam a sair do fundo de reserva legal, quando na realidade
 * saíam mesmo da conta que o administrador tinha selecionado.
 * "Depósito a Prazo" conta como Fundo de Reserva porque o próprio produto
 * admite guardar lá o fundo (pedido explícito do utilizador nesta sessão).
 */
export function ehContaFundoReserva(tipo: string | undefined | null): boolean {
  return tipo === "Fundo Comum de Reserva (FCR)" || tipo === "Depósito a Prazo";
}

/**
 * Compara um valor de seguro já registado (seguradora, nº de apólice,
 * validade) com o que a IA acabou de ler de um documento novo — devolve
 * null quando não há nada a assinalar (a IA não encontrou nada, ou é igual
 * ao que já estava), para quem recebe um documento novo (administração, via
 * modal ou notificação push) ver sempre exatamente o que mudou em vez de o
 * valor ser substituído em silêncio por cima do antigo.
 */
export function descreverMudancaSeguro(campo: string, antigo: string | null | undefined, novo: string | null | undefined): string | null {
  if (!novo) return null;
  if (!antigo) return `${campo}: ${novo} (novo)`;
  if (antigo === novo) return null;
  return `${campo}: ${antigo} → ${novo}`;
}

// Resumo compacto de dados financeiros REAIS para dar a um assistente de IA
// genérico (ex: Assistente Gemini IA Ativa, DraggableAIFloatingButton) como
// contexto — sem isto, o assistente só conhecia o nome/morada/NIF do
// prédio e, perante uma pergunta como "calcula o total do FCR por mês de
// todas as frações", só conseguia explicar a fórmula legal (Art. 1429.º-A)
// em vez de calcular o valor real, por não ter nenhum dado para calcular.
// Usa sempre a quota do aviso "Quota Ordinária" mais recente de cada
// fração (o mesmo critério usado no Mapa de Pagamentos), nunca um valor
// inventado.
export function resumoFinanceiroRealParaIA(fracoes: Fracao[], avisos: Aviso[], contas: Conta[]): string {
  if (fracoes.length === 0) return "Sem frações cadastradas neste prédio.";

  let totalFcrMensal = 0;
  let totalOrdinariaMensal = 0;
  const linhasFracoes: string[] = [];

  fracoes.forEach((f) => {
    const avisosOrdinarios = avisos
      .filter((a) => a.id_fracao === f.id_fracao && a.tipo === "Quota Ordinária")
      .slice()
      .sort((a, b) => (a.vencimento || a.data).localeCompare(b.vencimento || b.data));
    const maisRecente = avisosOrdinarios[avisosOrdinarios.length - 1];
    const fcr = Number(maisRecente?.valor_fundo_reserva || 0);
    const ordinaria = Number(maisRecente?.valor || 0) - fcr;
    totalFcrMensal += fcr;
    totalOrdinariaMensal += ordinaria;
    linhasFracoes.push(
      `Fração ${f.fracao_nome} (${f.permilagem || 0}‰): Quota Ordinária ${ordinaria.toFixed(2)}€ + FCR ${fcr.toFixed(2)}€ = ${(ordinaria + fcr).toFixed(2)}€/mês`
    );
  });

  const saldoFcrContas = contas.filter((c) => ehContaFundoReserva(c.tipo)).reduce((s, c) => s + (Number(c.saldo) || 0), 0);
  const saldoGestaoCorrente = contas.filter((c) => !ehContaFundoReserva(c.tipo)).reduce((s, c) => s + (Number(c.saldo) || 0), 0);

  return [
    `Quotas mensais atuais por fração (${fracoes.length} frações):`,
    ...linhasFracoes,
    `TOTAL mensal de Fundo Comum de Reserva (FCR) de todas as frações: ${totalFcrMensal.toFixed(2)}€`,
    `TOTAL mensal de Quota Ordinária (sem FCR) de todas as frações: ${totalOrdinariaMensal.toFixed(2)}€`,
    `Saldo atual acumulado em conta(s) de Fundo Comum de Reserva: ${saldoFcrContas.toFixed(2)}€`,
    `Saldo atual acumulado em conta(s) de gestão corrente: ${saldoGestaoCorrente.toFixed(2)}€`
  ].join("\n");
}

export const formatDatePT = (dateStr: string | undefined): string => {
  if (!dateStr) return "";
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    if (parts[0].length === 4) {
      return `${parts[2]}-${parts[1]}-${parts[0]}`;
    }
    return dateStr;
  }
  return dateStr;
};

export const formatDateISO = (datePTStr: string | undefined): string => {
  if (!datePTStr) return "";
  const parts = datePTStr.split('-');
  if (parts.length === 3) {
    if (parts[2].length === 4) {
      return `${parts[2]}-${parts[1]}-${parts[0]}`;
    }
    return datePTStr;
  }
  return datePTStr;
};

export function downloadBlob(blob: Blob, fileName: string) {
  try {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
      if (document.body.contains(link)) {
        document.body.removeChild(link);
      }
      URL.revokeObjectURL(url);
    }, 1000);
  } catch (err) {
    console.error("Erro ao descarregar ficheiro:", err);
  }
}

// Exporta uma tabela genérica (data/descrição/valor/etc.) para PDF, com
// cabeçalho, colunas alinhadas e paginação automática — usado pelo Extrato
// Consolidado (relatório filtrado) e reutilizável para qualquer outra
// listagem tabular. Sem depender de jspdf-autotable (não instalado);
// desenha as colunas à mão, ao mesmo estilo dos restantes PDFs desta app.
export function exportarTabelaParaPDF(
  titulo: string,
  subtitulo: string,
  colunas: { label: string; largura: number; alinhamento?: "left" | "right" }[],
  linhas: string[][],
  fileName: string,
  buildingName?: string
) {
  try {
    const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
    doc.setLanguage("pt");
    let y = addPdfHeaderWithLogo(doc, buildingName);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.setTextColor(15, 23, 42);
    doc.text(titulo, 14, y);
    y += 5;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(subtitulo, 14, y);
    y += 6;

    const margemEsquerda = 14;
    const alturaLinha = 6;

    const desenharCabecalho = () => {
      doc.setFillColor(15, 23, 42);
      doc.rect(margemEsquerda, y, colunas.reduce((s, c) => s + c.largura, 0), alturaLinha, "F");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      doc.setTextColor(255, 255, 255);
      let x = margemEsquerda;
      colunas.forEach(c => {
        doc.text(c.label, c.alinhamento === "right" ? x + c.largura - 2 : x + 2, y + 4, { align: c.alinhamento === "right" ? "right" : "left" });
        x += c.largura;
      });
      y += alturaLinha;
    };

    desenharCabecalho();

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    linhas.forEach((linha, idx) => {
      if (y > 195) {
        doc.addPage();
        y = 16;
        desenharCabecalho();
      }
      if (idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margemEsquerda, y, colunas.reduce((s, c) => s + c.largura, 0), alturaLinha, "F");
      }
      doc.setTextColor(30, 41, 59);
      let x = margemEsquerda;
      linha.forEach((valor, i) => {
        const largura = colunas[i]?.largura || 20;
        const alinhado = colunas[i]?.alinhamento === "right";
        const texto = doc.splitTextToSize(String(valor ?? ""), largura - 4)[0] || "";
        doc.text(texto, alinhado ? x + largura - 2 : x + 2, y + 4, { align: alinhado ? "right" : "left" });
        x += largura;
      });
      y += alturaLinha;
    });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184);
    doc.text(`Gerado por CondoManager AI em ${new Date().toLocaleString("pt-PT")} — ${linhas.length} registo(s)`, margemEsquerda, 204);

    const blob = doc.output("blob");
    downloadBlob(blob, fileName.endsWith(".pdf") ? fileName : `${fileName}.pdf`);
    return true;
  } catch (err) {
    console.error("Erro ao exportar tabela para PDF:", err);
    if (typeof alert !== "undefined") alert("Ocorreu um erro ao gerar o PDF do relatório.");
    return false;
  }
}

// Exporta\u00E7\u00E3o de relat\u00F3rios para Excel \u2014 antes gerava um .csv disfar\u00E7ado de
// .xls (sem formata\u00E7\u00E3o nenhuma, s\u00F3 texto separado por ";"), usado em todo o
// projeto (16 ecr\u00E3s diferentes partilham esta mesma fun\u00E7\u00E3o). Passa agora a
// gerar um .xlsx real, com o log\u00F3tipo oficial, cores da marca no cabe\u00E7alho,
// largura de coluna ajustada ao conte\u00FAdo e linhas alternadas \u2014 mantendo a
// mesma assinatura (filename, headers, rows) para n\u00E3o obrigar a mexer em
// nenhum dos ecr\u00E3s que j\u00E1 a chamam.
export async function exportToXLS(filename: string, headers: string[], rows: string[][]) {
  // "await import('exceljs')" busca um ficheiro JS com um hash próprio
  // (gerado a cada build) — se, entretanto, foi publicada uma versão nova
  // da app (este prédio publicou mais de 10 vezes num único dia nesta
  // sessão), esse hash deixa de existir no servidor e o pedido falha com
  // "Failed to fetch dynamically imported module", mesmo sem nenhum erro
  // nos dados. Sem distinguir isto do resto, qualquer exportação caía
  // sempre no CSV simples sem explicação nenhuma — exatamente como
  // aconteceu com o Mapa de Pagamentos, confirmado pelo administrador.
  let ExcelJS: any;
  try {
    ExcelJS = (await import("exceljs")).default;
  } catch (errImport: any) {
    const ehFalhaDeChunk = /dynamically imported module|loading chunk|failed to fetch/i.test(errImport?.message || "");
    if (ehFalhaDeChunk) {
      alert("Foi publicada uma nova versão da aplicação depois desta página ter aberto. Atualiza a página (F5) e tenta exportar outra vez — vai sair o ficheiro Excel formatado, não um CSV simples.");
      return;
    }
    throw errImport;
  }
  try {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "CondoManager AI";
    workbook.created = new Date();

    const sheet = workbook.addWorksheet("Relat\u00F3rio", { views: [{ showGridLines: false }] });
    const numCols = Math.max(headers.length, 1);

    try {
      const base64Logo = (LOGO_HORIZONTAL_BASE64 || "").split(",")[1];
      if (base64Logo) {
        const imageId = workbook.addImage({ base64: base64Logo, extension: "png" });
        sheet.addImage(imageId, { tl: { col: 0, row: 0.1 }, ext: { width: 200, height: 48 } });
      }
    } catch (errLogo) {
      console.warn("[exportToXLS] N\u00E3o foi poss\u00EDvel incluir o log\u00F3tipo:", errLogo);
    }
    sheet.getRow(1).height = 20;
    sheet.getRow(2).height = 20;
    sheet.getRow(3).height = 10;

    const tituloLimpo = filename.replace(/_/g, " ").replace(/\.(xlsx?|csv)$/i, "");
    sheet.mergeCells(4, 1, 4, numCols);
    const celulaTitulo = sheet.getCell(4, 1);
    celulaTitulo.value = tituloLimpo;
    celulaTitulo.font = { bold: true, size: 13, color: { argb: "FF0F172A" } };
    celulaTitulo.alignment = { vertical: "middle", horizontal: "left" };

    sheet.mergeCells(5, 1, 5, numCols);
    const celulaData = sheet.getCell(5, 1);
    const agora = new Date();
    celulaData.value = `Gerado em ${agora.toLocaleDateString("pt-PT")} \u00E0s ${agora.toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" })} \u2014 CondoManager AI`;
    celulaData.font = { italic: true, size: 9, color: { argb: "FF64748B" } };

    const HEADER_ROW = 7;
    const headerRow = sheet.getRow(HEADER_ROW);
    headers.forEach((h, i) => {
      const cell = headerRow.getCell(i + 1);
      cell.value = h;
      cell.font = { bold: true, size: 10, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF059669" } };
      cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
      cell.border = { bottom: { style: "medium", color: { argb: "FF047857" } } };
    });
    headerRow.height = 24;

    rows.forEach((row, rIdx) => {
      const excelRow = sheet.getRow(HEADER_ROW + 1 + rIdx);
      for (let cIdx = 0; cIdx < numCols; cIdx++) {
        const val = row[cIdx] ?? "";
        const cell = excelRow.getCell(cIdx + 1);
        const comoNumero = typeof val === "string" && /^-?\d+([.,]\d{1,2})?\s?\u20AC?$/.test(val.trim());
        cell.value = comoNumero ? Number(val.replace(",", ".").replace("\u20AC", "").trim()) : val;
        cell.font = { size: 9.5, color: { argb: "FF1E293B" } };
        cell.alignment = { vertical: "middle", horizontal: comoNumero ? "right" : "left" };
        cell.border = {
          top: { style: "hair", color: { argb: "FFE2E8F0" } },
          bottom: { style: "hair", color: { argb: "FFE2E8F0" } }
        };
        if (rIdx % 2 === 1) {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
        }
      }
    });

    headers.forEach((h, i) => {
      const maiorConteudo = rows.reduce((max, r) => Math.max(max, String(r[i] ?? "").length), h.length);
      sheet.getColumn(i + 1).width = Math.min(Math.max(maiorConteudo + 3, 10), 45);
    });

    sheet.views = [{ state: "frozen", ySplit: HEADER_ROW, showGridLines: false }];

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const nomeFinal = filename.replace(/\.(xlsx?|csv)$/i, "") + ".xlsx";
    downloadBlob(blob, nomeFinal);
  } catch (err) {
    console.error("[exportToXLS] Erro ao gerar Excel formatado, a usar CSV simples como alternativa:", err);
    let csvContent = "\uFEFF";
    csvContent += headers.join(";") + "\n";
    rows.forEach(row => {
      csvContent += row.map(v => typeof v === 'string' ? `"${v.replace(/"/g, '""')}"` : v).join(";") + "\n";
    });
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    downloadBlob(blob, filename.replace(/\.(xlsx?|csv)$/i, "") + ".csv");
  }
}

export async function generateAndDownloadPdf(
  title: string,
  sections: {
    heading?: string;
    content?: string | string[];
    // Alinhamento do texto desta secção — "right" para blocos de
    // data/assinatura de encerramento (convenção portuguesa de colocar a
    // localidade/data e a assinatura do lado direito da folha). Omitido ou
    // "left" mantém o comportamento habitual, para não alterar nenhum dos
    // restantes chamadores desta função genérica.
    align?: "left" | "right";
    // Tabela desenhada à mão (mesmo estilo de exportarTabelaParaPDF, mas
    // embutida no corpo do relatório em vez de um PDF próprio) — para
    // rubricas que precisam de colunas alinhadas (ex: "Despesas por
    // Fornecedor") em vez de uma lista de texto simples. Larguras em mm,
    // devem somar ~182 (a largura de conteúdo já usada pelo resto desta
    // função, entre as margens de 14mm de cada lado de uma página A4
    // retrato). Quando presente, "content" é ignorado nessa secção.
    table?: { colunas: { label: string; largura: number; alinhamento?: "left" | "right" }[]; linhas: string[][] };
    // Gráficos de repartição (barras horizontais + um "donut" de eficiência),
    // desenhados à mão com jsPDF — réplica, em PDF, do bloco "Gráficos de
    // Repartição de Despesas" já existente no ecrã do Relatório Financeiro
    // (GestaoRelatorios.tsx), pedido explícito do administrador ("quero o
    // pdf... tal como ele aparece na plataforma, com gráficos").
    barras?: {
      itens: { label: string; valorTexto: string; pct: number }[];
      eficiencia?: { pct: number; descricao: string };
    };
  }[],
  fileName: string,
  metadata?: { label: string; value: string }[],
  // Bloco opcional de identificação da Administração + assinatura digital no
  // final do relatório — mesmo padrão (hash de verificação + imagem de
  // predio.patrimonio.assinatura_admin_base64, ou traço em branco) já usado
  // em generateDynamicReportPDF, recibos e correspondência. Opcional para
  // não alterar o comportamento dos outros chamadores desta função genérica.
  assinatura?: { predio: any; administradorNome?: string },
  // Opções de layout adicionais. lineHeightFactor ajusta o espaçamento
  // entre linhas dentro de um mesmo parágrafo de texto corrido (jsPDF usa
  // 1.15 por omissão, o que fica muito apertado em parágrafos longos como
  // a Declaração de Dívidas ao Condomínio) — só aplicado quando indicado,
  // para não alterar o espaçamento dos restantes chamadores desta função.
  options?: { lineHeightFactor?: number }
) {
  try {
    const doc = new jsPDF({
      orientation: "portrait",
      unit: "mm",
      format: "a4"
    });
    doc.setLanguage("pt");
    if (options?.lineHeightFactor) doc.setLineHeightFactor(options.lineHeightFactor);

    // Top Header: Logo centered at top (NO BARS)
    let y = addPdfHeaderWithLogo(doc);

    doc.setTextColor(15, 23, 42); // Slate 900

    // Title
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    const titleLines = doc.splitTextToSize(title, 180);
    doc.text(titleLines, 105, y, { align: "center" });
    y += (titleLines.length * 6) + 4;

    // Metadata box
    if (metadata && metadata.length > 0) {
      const boxHeight = Math.max(18, Math.ceil(metadata.length / 2) * 6 + 4);
      doc.setFillColor(241, 245, 249);
      doc.rect(14, y, 182, boxHeight, "F");
      doc.setDrawColor(203, 213, 225);
      doc.rect(14, y, 182, boxHeight, "S");

      doc.setFont("helvetica", "normal");
      doc.setFontSize(8.5);
      let metaY = y + 5;
      metadata.forEach((m, idx) => {
        const xPos = idx % 2 === 0 ? 18 : 108;
        doc.text(`${m.label}: ${m.value}`, xPos, metaY);
        if (idx % 2 === 1 || idx === metadata.length - 1) metaY += 5.5;
      });
      y += boxHeight + 8;
    }

    // Body Sections
    for (const sec of sections) {
      if (y > 265) {
        doc.addPage();
        addPdfWatermark(doc);
        y = 20;
      }

      if (sec.heading) {
        doc.setFont("helvetica", "bold");
        doc.setFontSize(10.5);
        doc.setTextColor(4, 120, 87);
        doc.text(sec.heading, 14, y);
        y += 6;
      }

      if (sec.barras) {
        const { itens, eficiencia } = sec.barras;
        const margemEsquerda = 14;
        const larguraBarra = 110;

        doc.setFont("helvetica", "bold");
        doc.setFontSize(7.5);
        doc.setTextColor(71, 85, 105);
        doc.text("DESPESAS POR CATEGORIA", margemEsquerda, y);
        y += 5;

        itens.forEach(item => {
          if (y + 8 > 270) {
            doc.addPage();
            addPdfWatermark(doc);
            y = 20;
          }
          doc.setFont("helvetica", "normal");
          doc.setFontSize(7.5);
          doc.setTextColor(51, 65, 85);
          doc.text(item.label, margemEsquerda, y);
          doc.setFont("helvetica", "bold");
          doc.text(`${item.valorTexto} (${item.pct.toFixed(0)}%)`, margemEsquerda + larguraBarra, y, { align: "right" });
          y += 1.5;
          doc.setFillColor(226, 232, 240);
          doc.roundedRect(margemEsquerda, y, larguraBarra, 2.2, 1.1, 1.1, "F");
          const larguraPreenchida = Math.max(0, Math.min(100, item.pct)) / 100 * larguraBarra;
          if (larguraPreenchida > 0.5) {
            doc.setFillColor(37, 99, 235);
            doc.roundedRect(margemEsquerda, y, larguraPreenchida, 2.2, 1.1, 1.1, "F");
          }
          y += 5.5;
        });

        // "Donut" de eficiência — desenhado como fatias triangulares de 1º a
        // partir do centro (jsPDF não tem um primitivo nativo de arco
        // preenchido), com um círculo branco por cima a abrir o "buraco" do
        // donut, réplica do anel azul mostrado no ecrã.
        if (eficiencia) {
          const cx = margemEsquerda + larguraBarra + 30;
          const cyTopo = y - (itens.length * 7) - 5;
          const cy = Math.max(cyTopo, 30);
          const rOuter = 13;
          const rInner = 8.5;

          doc.setFont("helvetica", "bold");
          doc.setFontSize(7);
          doc.setTextColor(71, 85, 105);
          doc.text("EFICIÊNCIA", cx, cy - rOuter - 4, { align: "center" });

          doc.setFillColor(226, 232, 240);
          doc.circle(cx, cy, rOuter, "F");

          const pctClamp = Math.max(0, Math.min(100, eficiencia.pct));
          const passos = Math.max(1, Math.round(360 * (pctClamp / 100)));
          doc.setFillColor(37, 99, 235);
          for (let i = 0; i < passos; i++) {
            const a0 = (-90 + i) * (Math.PI / 180);
            const a1 = (-90 + i + 1) * (Math.PI / 180);
            const x1 = cx + rOuter * Math.cos(a0), y1 = cy + rOuter * Math.sin(a0);
            const x2 = cx + rOuter * Math.cos(a1), y2 = cy + rOuter * Math.sin(a1);
            doc.triangle(cx, cy, x1, y1, x2, y2, "F");
          }
          doc.setFillColor(255, 255, 255);
          doc.circle(cx, cy, rInner, "F");

          doc.setFont("helvetica", "bold");
          doc.setFontSize(9);
          doc.setTextColor(30, 41, 59);
          doc.text(`${pctClamp.toFixed(0)}%`, cx, cy + 1.2, { align: "center" });

          doc.setFont("helvetica", "normal");
          doc.setFontSize(6.5);
          doc.setTextColor(100, 116, 139);
          const descLinhas = doc.splitTextToSize(eficiencia.descricao, 48);
          doc.text(descLinhas, cx, cy + rOuter + 5, { align: "center" });
        }

        y += 6;
        continue;
      }

      if (sec.table) {
        const { colunas, linhas } = sec.table;
        const margemEsquerda = 14;
        const alturaLinhaTabela = 5.5;
        const larguraTotal = colunas.reduce((s, c) => s + c.largura, 0);

        const desenharCabecalhoTabela = () => {
          doc.setFillColor(15, 23, 42);
          doc.rect(margemEsquerda, y, larguraTotal, alturaLinhaTabela, "F");
          doc.setFont("helvetica", "bold");
          doc.setFontSize(7);
          doc.setTextColor(255, 255, 255);
          let x = margemEsquerda;
          colunas.forEach(c => {
            // Sem isto, um título de coluna mais comprido do que a própria
            // coluna (ex: "OUTRAS SITUAÇÕES" numa coluna estreita) escrevia-se
            // por cima da coluna vizinha em vez de ser cortado — bug real
            // confirmado num relatório já gerado, com dois títulos colados
            // sem espaço nenhum entre eles.
            const textoTitulo = doc.splitTextToSize(c.label, c.largura - 3)[0] || "";
            doc.text(textoTitulo, c.alinhamento === "right" ? x + c.largura - 1.5 : x + 1.5, y + 3.8, { align: c.alinhamento === "right" ? "right" : "left" });
            x += c.largura;
          });
          y += alturaLinhaTabela;
        };

        if (y + alturaLinhaTabela > 270) {
          doc.addPage();
          addPdfWatermark(doc);
          y = 20;
        }
        desenharCabecalhoTabela();

        doc.setFont("helvetica", "normal");
        doc.setFontSize(7);
        linhas.forEach((linha, idx) => {
          if (y + alturaLinhaTabela > 270) {
            doc.addPage();
            addPdfWatermark(doc);
            y = 20;
            desenharCabecalhoTabela();
          }
          if (idx % 2 === 1) {
            doc.setFillColor(248, 250, 252);
            doc.rect(margemEsquerda, y, larguraTotal, alturaLinhaTabela, "F");
          }
          doc.setTextColor(30, 41, 59);
          let x = margemEsquerda;
          linha.forEach((valor, i) => {
            const largura = colunas[i]?.largura || 20;
            const alinhado = colunas[i]?.alinhamento === "right";
            const texto = doc.splitTextToSize(String(valor ?? ""), largura - 3)[0] || "";
            doc.text(texto, alinhado ? x + largura - 1.5 : x + 1.5, y + 3.8, { align: alinhado ? "right" : "left" });
            x += largura;
          });
          y += alturaLinhaTabela;
        });
        y += 4;
        continue;
      }

      doc.setFont("helvetica", "normal");
      doc.setFontSize(8.5);
      doc.setTextColor(15, 23, 42);

      const items = Array.isArray(sec.content) ? sec.content : [sec.content || ""];
      for (const item of items) {
        if (y > 265) {
          doc.addPage();
          addPdfWatermark(doc);
          y = 20;
        }
        if (item === "") {
          y += 4.2;
          continue;
        }
        const lines = doc.splitTextToSize(item, 180);
        if (sec.align === "right") {
          doc.text(lines, 196, y, { align: "right" });
        } else {
          doc.text(lines, 14, y);
        }
        y += (lines.length * 4.2) + 2;
      }
      y += 4;
    }

    // Bloco de identificação da Administração + assinatura digital (opcional)
    if (assinatura?.predio) {
      if (y > 250) {
        doc.addPage();
        addPdfWatermark(doc);
        y = 20;
      }
      const timestampEmissao = new Date();
      const hashBuffer = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(`${assinatura.predio?.nome || ""}|${title}|${fileName}|${timestampEmissao.toISOString()}`)
      );
      const codigoVerificacao = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 16).toUpperCase();
      const administradorNome = assinatura.administradorNome || "Administrador do Condomínio";

      doc.setDrawColor(203, 213, 225);
      doc.rect(14, y, 182, 23, "S");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7);
      doc.setTextColor(100, 116, 139);
      doc.text("EMISSÃO OFICIAL DA ADMINISTRAÇÃO DO CONDOMÍNIO", 18, y + 4.5);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(6.5);
      doc.text(`Plataforma CondoManager AI — Edifício ${assinatura.predio?.nome || ""}`, 18, y + 9);
      doc.text(`Emitido em: ${timestampEmissao.toLocaleString("pt-PT")}`, 18, y + 13.5);
      doc.setFont("helvetica", "bold");
      doc.text(`Código de Verificação: ${codigoVerificacao}`, 18, y + 18.5);

      doc.setFont("helvetica", "bold");
      doc.text("ASSINATURA DA ADMINISTRAÇÃO", 130, y + 4.5);

      const assinaturaAdminBase64 = (assinatura.predio?.patrimonio as any)?.assinatura_admin_base64;
      let assinaturaDesenhada = false;
      if (assinaturaAdminBase64 && String(assinaturaAdminBase64).startsWith("data:image")) {
        try {
          doc.addImage(assinaturaAdminBase64, "PNG", 130, y + 6, 45, 11);
          assinaturaDesenhada = true;
        } catch (e) {
          console.warn("Não foi possível incluir a assinatura digital no relatório:", e);
        }
      }
      doc.setFont("helvetica", "normal");
      doc.setFontSize(6.5);
      if (!assinaturaDesenhada) {
        doc.setFont("helvetica", "italic");
        doc.text("__________________________________", 130, y + 15.5);
      } else {
        doc.setDrawColor(203, 213, 225);
        doc.line(130, y + 18, 175, y + 18);
      }
      doc.setFont("helvetica", "normal");
      doc.text(administradorNome, 130, y + 20.5);

      y += 28;
    }

    const finalPdfName = fileName.toLowerCase().endsWith(".pdf") ? fileName : `${fileName}.pdf`;
    const blob = doc.output("blob");
    downloadBlob(blob, finalPdfName);
  } catch (err) {
    console.error("Erro ao gerar PDF:", err);
  }
}

export function downloadDocHtml(title: string, htmlBody: string, fileName: string) {
  const fullHtml = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>${title}</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 30px; color: #0f172a; line-height: 1.5; position: relative; }
    .watermark { position: fixed; top: 30%; left: 25%; width: 320px; opacity: 0.08; pointer-events: none; z-index: -1; }
    h1 { color: #047857; font-size: 18px; border-bottom: 2px solid #047857; padding-bottom: 6px; }
    p, li { font-size: 11px; }
  </style>
</head>
<body>
  <div class="watermark"><img src="/marca/19-marca-dagua-logo-cinza-claro.png" width="320" alt="" /></div>
  ${fullHtmlBody(htmlBody)}
</body>
</html>`;
  const blob = new Blob(['\ufeff', fullHtml], { type: 'application/msword' });
  const finalDocName = fileName.toLowerCase().endsWith(".doc") ? fileName : `${fileName}.doc`;
  downloadBlob(blob, finalDocName);
}

function fullHtmlBody(content: string): string {
  return content;
}

export function downloadEmailDocument(subject: string, from: string, to: string, bodyText: string, fileName: string) {
  const emlContent = `From: ${from}
To: ${to}
Subject: ${subject}
Date: ${new Date().toUTCString()}
MIME-Version: 1.0
Content-Type: text/plain; charset=utf-8

${bodyText}
`;
  const blob = new Blob([emlContent], { type: 'text/plain;charset=utf-8;' });
  const finalName = fileName.toLowerCase().endsWith(".eml") ? fileName : `${fileName}.eml`;
  downloadBlob(blob, finalName);
}

export function computeTransferCode(morada: string | undefined, numPorta: string | undefined, piso: string | undefined, fracao_nome: string | undefined): string {
  if (!morada) return "CONDOMINIO";
  const palavras = morada.split(/[\s,]+/);
  const ignorarArtigos = ["de", "do", "dos", "da", "das", "a", "o", "e"];
  const palavrasFiltradas = palavras.filter(p => p && !ignorarArtigos.includes(p.toLowerCase()));
  
  // Take initials of up to 2 words of the street (e.g., "Rua Bento" -> RB)
  const iniciais = palavrasFiltradas
    .slice(0, 2)
    .map(p => p[0].toUpperCase())
    .join("");
  
  const num = (numPorta || "").trim().replace(/[^0-9]/g, "");
  const p = (piso || "").trim().replace(/[^a-zA-Z0-9]/g, "");
  const f = (fracao_nome || "").trim().replace(/[^a-zA-Z0-9]/g, "");
  
  return `${iniciais}${num}${p}${f}`.toUpperCase();
}

export function copyTextToClipboard(text: string): boolean {
  try {
    const textArea = document.createElement("textarea");
    textArea.value = text;
    document.body.appendChild(textArea);
    textArea.select();
    document.execCommand('copy');
    document.body.removeChild(textArea);
    return true;
  } catch (err) {
    return false;
  }
}

export function downloadFichaCondominoVaziaPDF(
  predioNome: string = "Condomínio Activo", 
  morada: string = "", 
  initialData?: Record<string, string>
) {
  try {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    doc.setLanguage("pt");

    // 1. Top Header: Logo centered at top (NO BARS)
    let y = addPdfHeaderWithLogo(doc);

    // Title
    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text("FICHA DE REGISTO DE CONDÓMINO / PROPRIETÁRIO", 105, y, { align: "center" });
    y += 7;

    // Building metadata box (Address ONLY - No building name)
    doc.setFillColor(248, 250, 252);
    doc.rect(14, y, 182, 10, "F");
    doc.setDrawColor(203, 213, 225);
    doc.rect(14, y, 182, 10, "S");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`Morada do Edifício: ${morada || initialData?.morada_edificio || "Registo Oficial de Fração"} | Ano do Exercício: 2026`, 18, y + 6.5);

    y += 15;

    const drawBoxWithFields = (title: string, fields: { label: string; placeholder?: string; widthPct?: number; key?: string; value?: string }[]) => {
      if (title) {
        y += 4;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(9.5);
        doc.setTextColor(4, 120, 87);
        doc.text(title, 14, y);
        y += 5;
      }

      doc.setDrawColor(203, 213, 225);
      doc.setFillColor(255, 255, 255);

      let currentX = 14;
      const totalWidth = 182;

      fields.forEach(f => {
        const fieldW = (f.widthPct || 100) * totalWidth / 100;
        doc.rect(currentX, y, fieldW, 11, "S");

        doc.setFont("helvetica", "bold");
        doc.setFontSize(6.5);
        doc.setTextColor(100, 116, 139);
        doc.text(f.label.toUpperCase(), currentX + 2.5, y + 3.5);

        const fieldKey = f.key || f.label.replace(/[^a-zA-Z0-9]/g, "_").toLowerCase();
        const val = (initialData && initialData[fieldKey]) || f.value || "";

        if ((doc as any).AcroFormTextField) {
          try {
            const tf = new (doc as any).AcroFormTextField();
            tf.Rect = [currentX + 2, y + 4.2, fieldW - 4, 5.8];
            tf.multiline = false;
            tf.fieldName = fieldKey;
            tf.fontSize = 8;
            tf.fontName = "helvetica";
            tf.value = val;
            doc.addField(tf);
          } catch (e) {
            if (val || f.placeholder) {
              doc.setFont("helvetica", "normal");
              doc.setFontSize(7.5);
              doc.setTextColor(15, 23, 42);
              doc.text(val || f.placeholder || "", currentX + 3, y + 8.5);
            }
          }
        } else if (val || f.placeholder) {
          doc.setFont("helvetica", "normal");
          doc.setFontSize(7.5);
          doc.setTextColor(15, 23, 42);
          doc.text(val || f.placeholder || "", currentX + 3, y + 8.5);
        }

        currentX += fieldW;
      });

      y += 11;
    };

    // 1. DADOS DE IDENTIFICAÇÃO DA FRAÇÃO
    drawBoxWithFields("1. IDENTIFICAÇÃO DA FRAÇÃO AUTÓNOMA", [
      { label: "Morada do Edifício", key: "morada_edificio", placeholder: morada || "Rua / Avenida...", widthPct: 35 },
      { label: "Piso", key: "piso", placeholder: "Piso...", widthPct: 15 },
      { label: "Letra / Designação", key: "letra", placeholder: "Letra...", widthPct: 20 },
      { label: "Permilagem (‰)", key: "permilagem", placeholder: "ex: 125‰", widthPct: 15 },
      { label: "Tipologia", key: "tipologia", placeholder: "ex: T2", widthPct: 15 }
    ]);

    // 2. DADOS DO PROPRIETÁRIO PRINCIPAL
    drawBoxWithFields("2. DADOS DO PROPRIETÁRIO PRINCIPAL", [
      { label: "Nome Completo *", key: "prop_nome", placeholder: "Ex: José Carlos Alves Guerra", widthPct: 50 },
      { label: "NIF Fiscal *", key: "prop_nif", placeholder: "Ex: 221230475", widthPct: 25 },
      { label: "Telemóvel *", key: "prop_tlm", placeholder: "Ex: 912345678", widthPct: 25 }
    ]);

    drawBoxWithFields("", [
      { label: "E-mail Oficial *", key: "prop_email", placeholder: "Ex: jose@email.com", widthPct: 35 },
      { label: "IBAN de Origem", key: "prop_iban", placeholder: "PT50...", widthPct: 40 },
      { label: "Data de Nascimento", key: "prop_data_nascimento", placeholder: "DD/MM/AAAA", widthPct: 25 }
    ]);

    drawBoxWithFields("", [
      { label: "Titular da Conta Bancária", key: "prop_titular", placeholder: "Nome do titular...", widthPct: 40 },
      { label: "Entidade Bancária", key: "prop_banco", placeholder: "Ex: BPI, CGD, ActivoBank", widthPct: 35 },
      { label: "Fotografia de Perfil", key: "foto", placeholder: "[ Espaço p/ Foto ]", widthPct: 25 }
    ]);

    // 2b. CONTA BANCÁRIA ADICIONAL (opcional — para conciliação quando o
    // pagamento pode vir de outra conta, ex: cônjuge ou conta conjunta)
    drawBoxWithFields("2b. CONTA BANCÁRIA ADICIONAL (SE APLICÁVEL)", [
      { label: "IBAN Adicional", key: "prop_iban_2", placeholder: "PT50...", widthPct: 40 },
      { label: "Titular", key: "prop_titular_2", placeholder: "Nome do titular...", widthPct: 35 },
      { label: "Entidade Bancária", key: "prop_banco_2", placeholder: "Ex: BPI, CGD, ActivoBank", widthPct: 25 }
    ]);

    // 3. COPROPRIETÁRIOS ADICIONAIS
    drawBoxWithFields("3. COPROPRIETÁRIOS ADICIONAIS (SE APLICÁVEL)", [
      { label: "Nome Completo do Coproprietário", key: "coprop_nome", placeholder: "Ex: Ana Maria Guerra", widthPct: 35 },
      { label: "NIF Fiscal", key: "coprop_nif", placeholder: "Ex: 234567890", widthPct: 16 },
      { label: "E-mail", key: "coprop_email", placeholder: "ana@email.com", widthPct: 19 },
      { label: "Telemóvel", key: "coprop_tlm", placeholder: "919888777", widthPct: 15 },
      { label: "Data de Nascimento", key: "coprop_data_nascimento", placeholder: "DD/MM/AAAA", widthPct: 15 }
    ]);

    // 4. A FRAÇÃO ENCONTRA-SE ARRENDADA? (S / N) + INQUILINO
    drawBoxWithFields("4. A FRAÇÃO ENCONTRA-SE ARRENDADA?", [
      { label: "Fração Arrendada?", key: "is_arrendada", placeholder: "NÃO / SIM", widthPct: 35 },
      { label: "Nome Completo do Arrendatário / Inquilino", key: "inq_nome", placeholder: "Nome do arrendatário...", widthPct: 65 }
    ]);

    drawBoxWithFields("", [
      { label: "NIF Fiscal do Arrendatário", key: "inq_nif", placeholder: "NIF...", widthPct: 20 },
      { label: "E-mail do Arrendatário", key: "inq_email", placeholder: "email@arrendatario.pt", widthPct: 32 },
      { label: "Telemóvel do Arrendatário", key: "inq_tlm", placeholder: "929887766", widthPct: 28 },
      { label: "Data de Nascimento", key: "inq_data_nascimento", placeholder: "DD/MM/AAAA", widthPct: 20 }
    ]);

    drawBoxWithFields("", [
      { label: "Morada de Residência Alternativa do Proprietário (Se Arrendada)", key: "prop_morada_alt", placeholder: "Morada habitual onde o proprietário residir...", widthPct: 100 }
    ]);

    // 5. DECLARAÇÃO E CONSENTIMENTO RGPD
    y += 6;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(4, 120, 87);
    doc.text("5. DECLARAÇÃO E CONSENTIMENTO RGPD", 14, y);
    y += 4;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.8);
    doc.setTextColor(51, 65, 85);
    const rgpdText = "Declaro sob compromisso de honra que as informações prestadas nesta ficha de cadastro são verdadeiras. Nos termos do Regulamento Geral sobre a Proteção de Dados (RGPD - UE 2016/679), dou o meu consentimento expresso para o tratamento dos meus dados pessoais (nome, NIF, e-mail, contactos, IBAN e dados de fração) pela Administração do Condomínio e pela plataforma CondoManager AI, exclusivamente para efeitos de gestão do edifício, cobrança de quotas, convocatórias e comunicações oficiais.";
    const rgpdLines = doc.splitTextToSize(rgpdText, 182);
    doc.text(rgpdLines, 14, y);
    y += (rgpdLines.length * 3) + 3;

    doc.setDrawColor(203, 213, 225);
    doc.rect(14, y, 182, 6, "S");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7);
    doc.setTextColor(15, 23, 42);
    
    if ((doc as any).AcroFormCheckBox) {
      try {
        const cb = new (doc as any).AcroFormCheckBox();
        cb.Rect = [15, y + 0.8, 4.5, 4.5];
        cb.fieldName = "rgpd_consentimento";
        doc.addField(cb);
        doc.text("  Autorizo o tratamento dos meus dados pessoais nos termos da declaração RGPD acima descrita.", 21, y + 4);
      } catch (e) {
        doc.text("[   ] Autorizo o tratamento dos meus dados pessoais nos termos da declaração RGPD acima descrita.", 18, y + 4);
      }
    } else {
      doc.text("[   ] Autorizo o tratamento dos meus dados pessoais nos termos da declaração RGPD acima descrita.", 18, y + 4);
    }
    
    y += 9;

    // Signatures
    doc.setDrawColor(203, 213, 225);
    doc.rect(14, y, 85, 16, "S");
    doc.rect(111, y, 85, 16, "S");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text("DATA DE PREENCHIMENTO", 18, y + 4.5);

    if ((doc as any).AcroFormTextField) {
      try {
        const tfData = new (doc as any).AcroFormTextField();
        tfData.Rect = [18, y + 6.5, 75, 7];
        tfData.fieldName = "data_preenchimento";
        tfData.value = initialData?.data_preenchimento || new Date().toLocaleDateString("pt-PT");
        doc.addField(tfData);

        const tfSig = new (doc as any).AcroFormTextField();
        tfSig.Rect = [115, y + 6.5, 75, 7];
        tfSig.fieldName = "assinatura_nome";
        tfSig.value = initialData?.assinatura_nome || "";
        doc.addField(tfSig);
      } catch (e) {
        doc.text(initialData?.data_preenchimento || "____ / ____ / 2026", 18, y + 11);
      }
    } else {
      doc.text(initialData?.data_preenchimento || "____ / ____ / 2026", 18, y + 11);
    }

    doc.text("ASSINATURA DO PROPRIETÁRIO / CONDÓMINO", 115, y + 4.5);

    const blob = doc.output("blob");
    downloadBlob(blob, "Ficha_Cadastro_Condomino_Em_Branco.pdf");
  } catch (err) {
    console.error("Erro ao gerar Ficha de Cadastro Vazia PDF:", err);
  }
}

export interface DynamicReportOptions {
  predio: any;
  ambito: "PREDIO" | "FRACAO" | "TODAS";
  fracaoId?: string;
  tipoRelatorio: "extrato_quotas" | "balancete" | "fichas_condominos" | "debitos_incumprimento" | "obras_manutencao" | "resumo_executivo" | "recibos_emitidos";
  exercicio: string;
  fracoesList: any[];
  movimentosList?: any[];
  avisosList?: any[];
  incluirInquilinos?: boolean;
  incluirIbans?: boolean;
  incluirAssinatura?: boolean;
}

export async function generateDynamicReportPDF(opts: DynamicReportOptions) {
  try {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    doc.setLanguage("pt");
    const bName = opts.predio?.nome || opts.predio?.morada_linha1 || "Condomínio";
    let y = addPdfHeaderWithLogo(doc, bName);

    const titleMap: Record<string, string> = {
      extrato_quotas: "RELATÓRIO - EXTRATO DE QUOTAS & PAGAMENTOS",
      balancete: "RELATÓRIO - BALANCETE FINANCEIRO CONSOLIDADO",
      fichas_condominos: "RELATÓRIO - FICHAS & DADOS DE REGISTO",
      debitos_incumprimento: "RELATÓRIO - MAPA DE INCUMPRIMENTO & QUOTAS EM ATRASO",
      obras_manutencao: "RELATÓRIO - INTERVENÇÕES TÉCNICAS & VISTORIAS",
      resumo_executivo: "RELATÓRIO EXECUÇÃO E RESUMO GERAL DO EDIFÍCIO",
      recibos_emitidos: "RELATÓRIO - NOTAS DE COBRANÇA & RECIBOS EMITIDOS"
    };

    const targetTitle = titleMap[opts.tipoRelatorio] || "RELATÓRIO OFICIAL DO CONDOMÍNIO";

    // Title
    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(targetTitle, 105, y, { align: "center" });
    y += 6;

    // Filter Banner Box
    doc.setFillColor(241, 245, 249);
    doc.rect(14, y, 182, 12, "F");
    doc.setDrawColor(203, 213, 225);
    doc.rect(14, y, 182, 12, "S");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(4, 120, 87);
    
    const targetFracao = opts.fracoesList.find(f => f.id_fracao === opts.fracaoId);
    const scopeText = opts.ambito === "PREDIO" ? `ÂMBITO: EDIFÍCIO CONSOLIDADO (${opts.predio.nome})` : opts.ambito === "FRACAO" ? `ÂMBITO: FRAÇÃO ESPECÍFICA (${targetFracao ? targetFracao.fracao_nome : "A"})` : `ÂMBITO: TODAS AS FRAÇÕES (${opts.fracoesList.length} UNIDADES)`;

    doc.text(scopeText, 18, y + 4.5);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.setTextColor(71, 85, 105);
    doc.text(`EXERCÍCIO: ${opts.exercicio}  |  EMISSÃO: ${new Date().toLocaleDateString("pt-PT")}  |  EDIFÍCIO: ${opts.predio.nome}`, 18, y + 9);

    y += 18;

    // Filter list of fracoes based on ambito
    const scopeFracoes = opts.ambito === "FRACAO" && targetFracao ? [targetFracao] : opts.fracoesList;

    let totalQuotas = 0;
    let totalDividas = 0;

    if (opts.tipoRelatorio === "recibos_emitidos") {
      const idsFracoesScope = new Set(scopeFracoes.map((f: any) => f.id_fracao));
      const linhas = construirLinhasRecibosEmitidos(scopeFracoes, (opts.avisosList || []).filter((a: any) => idsFracoesScope.has(a.id_fracao)));

      // Build Table Header
      doc.setFillColor(226, 232, 240);
      doc.rect(14, y, 182, 7, "F");
      doc.setDrawColor(203, 213, 225);
      doc.rect(14, y, 182, 7, "S");

      doc.setFont("helvetica", "bold");
      doc.setFontSize(6.5);
      doc.setTextColor(15, 23, 42);
      doc.text("FRAÇÃO / PROPRIETÁRIO", 17, y + 4.5);
      doc.text("Nº RECIBO", 78, y + 4.5);
      doc.text("PARCELA", 105, y + 4.5);
      doc.text("EMISSÃO", 135, y + 4.5);
      doc.text("LIMITE PAG.", 155, y + 4.5);
      doc.text("VALOR / ESTADO", 175, y + 4.5);

      y += 7;

      linhas.forEach((l, idx) => {
        if (y > 265) {
          doc.addPage();
          y = addPdfHeaderWithLogo(doc);
        }

        const rowBg = idx % 2 === 0 ? 255 : 248;
        doc.setFillColor(rowBg, rowBg, rowBg);
        doc.rect(14, y, 182, 8, "F");
        doc.setDrawColor(226, 232, 240);
        doc.rect(14, y, 182, 8, "S");

        totalQuotas += l.valor;
        if (l.estado === "Pendente" || l.estado === "Paga Parcialmente") totalDividas += l.valor;

        doc.setFont("helvetica", "bold");
        doc.setFontSize(6.5);
        doc.setTextColor(15, 23, 42);
        doc.text(`Fr. ${l.fracao_nome} — ${l.proprietario_nome}`, 17, y + 5);

        doc.setFont("helvetica", "normal");
        doc.text(l.numero_recibo, 78, y + 5);
        doc.text(l.parcela, 105, y + 5);
        doc.text(new Date(l.data_emissao).toLocaleDateString("pt-PT"), 135, y + 5);
        doc.text(new Date(l.data_limite_pagamento).toLocaleDateString("pt-PT"), 155, y + 5);

        doc.setFont("helvetica", "bold");
        doc.setTextColor(l.estado === "Pendente" || l.estado === "Paga Parcialmente" ? 220 : 5, l.estado === "Pendente" || l.estado === "Paga Parcialmente" ? 38 : 150, l.estado === "Pendente" || l.estado === "Paga Parcialmente" ? 38 : 105);
        doc.text(`${l.valor.toFixed(2)}€ (${l.estado})`, 175, y + 5);

        y += 8;
      });

      y += 2;
      doc.setFillColor(236, 253, 245);
      doc.rect(14, y, 182, 9, "F");
      doc.setDrawColor(52, 211, 153);
      doc.rect(14, y, 182, 9, "S");

      doc.setFont("helvetica", "bold");
      doc.setFontSize(8);
      doc.setTextColor(4, 120, 87);
      doc.text(`TOTAL SUMÁRIO (${linhas.length} LINHA/S DE RECIBO)`, 17, y + 5.5);
      doc.text(`Total Emitido: ${totalQuotas.toFixed(2)}€`, 110, y + 5.5);
      doc.setTextColor(totalDividas > 0 ? 220 : 5, totalDividas > 0 ? 38 : 150, totalDividas > 0 ? 38 : 105);
      doc.text(`Total em Aberto: ${totalDividas.toFixed(2)}€`, 160, y + 5.5);

      y += 16;
    } else if (opts.tipoRelatorio === "extrato_quotas") {
      // Discriminado por mês/ano em dívida, com cada quota separada entre
      // Quota Mensal (ordinária) e Fundo Comum de Reserva — antes mostrava
      // só um total agregado por fração, sem indicar quais meses estavam
      // em falta nem quanto era FCR vs. quota ordinária.
      const MESES_PT = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
      const formatarMesAno = (dataStr: string) => {
        const d = new Date(dataStr);
        if (isNaN(d.getTime())) return dataStr || "—";
        return `${MESES_PT[d.getMonth()]}/${d.getFullYear()}`;
      };

      let totalGeralMensal = 0;
      let totalGeralFcr = 0;

      scopeFracoes.forEach((f) => {
        // getPendentesReaisDaFracao (não um filtro simples de estado) — a
        // mesma fonte usada no Mapa de Pagamentos/Relatórios de Dívidas, para
        // este relatório nunca mais mostrar um total diferente do resto da
        // app: deduplica o caso de um mês já pago por antecipação que
        // coexiste com a emissão mensal regular do mesmo mês ainda Pendente.
        const avisosFracao = getPendentesReaisDaFracao(opts.avisosList || [], f.id_fracao)
          .sort((a: any, b: any) => new Date(a.vencimento).getTime() - new Date(b.vencimento).getTime());

        if (y > 255) {
          doc.addPage();
          y = addPdfHeaderWithLogo(doc);
        }

        // Cabeçalho da fração
        doc.setFillColor(15, 23, 42);
        doc.rect(14, y, 182, 7, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(7.5);
        doc.setTextColor(255, 255, 255);
        doc.text(`FRAÇÃO ${f.fracao_nome} — ${f.proprietario?.nome || "Proprietário"}`, 17, y + 4.8);
        y += 7;

        if (avisosFracao.length === 0) {
          doc.setFillColor(240, 253, 244);
          doc.rect(14, y, 182, 7, "F");
          doc.setDrawColor(203, 213, 225);
          doc.rect(14, y, 182, 7, "S");
          doc.setFont("helvetica", "normal");
          doc.setFontSize(7);
          doc.setTextColor(5, 150, 105);
          doc.text("Sem meses em dívida — situação regularizada.", 17, y + 4.8);
          y += 9;
          return;
        }

        // Cabeçalho de colunas
        doc.setFillColor(226, 232, 240);
        doc.rect(14, y, 182, 6, "F");
        doc.setDrawColor(203, 213, 225);
        doc.rect(14, y, 182, 6, "S");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(6.5);
        doc.setTextColor(15, 23, 42);
        doc.text("MÊS / ANO", 17, y + 4);
        doc.text("TIPO", 60, y + 4);
        doc.text("QUOTA MENSAL", 108, y + 4);
        doc.text("FCR", 140, y + 4);
        doc.text("TOTAL / ESTADO", 165, y + 4);
        y += 6;

        let subtotalMensal = 0;
        let subtotalFcr = 0;

        avisosFracao.forEach((a: any, idx: number) => {
          if (y > 270) {
            doc.addPage();
            y = addPdfHeaderWithLogo(doc);
          }
          const fcr = Number(a.valor_fundo_reserva) || 0;
          const mensal = Number(a.valor) - fcr;
          subtotalMensal += mensal;
          subtotalFcr += fcr;
          totalGeralMensal += mensal;
          totalGeralFcr += fcr;

          const rowBg = idx % 2 === 0 ? 255 : 248;
          doc.setFillColor(rowBg, rowBg, rowBg);
          doc.rect(14, y, 182, 6.5, "F");
          doc.setDrawColor(226, 232, 240);
          doc.rect(14, y, 182, 6.5, "S");

          doc.setFont("helvetica", "normal");
          doc.setFontSize(7);
          doc.setTextColor(15, 23, 42);
          doc.text(formatarMesAno(a.vencimento), 17, y + 4.3);
          doc.setFontSize(6.5);
          doc.setTextColor(71, 85, 105);
          doc.text(a.tipo?.includes("Extraordinária") ? "Extraordinária" : "Ordinária", 60, y + 4.3);
          doc.setTextColor(15, 23, 42);
          doc.text(`${mensal.toFixed(2)}€`, 108, y + 4.3);
          doc.text(`${fcr.toFixed(2)}€`, 140, y + 4.3);

          doc.setFont("helvetica", "bold");
          doc.setTextColor(a.estado === "Pendente" ? 220 : 217, a.estado === "Pendente" ? 38 : 119, a.estado === "Pendente" ? 38 : 6);
          doc.text(`${Number(a.valor).toFixed(2)}€ (${a.estado})`, 165, y + 4.3);

          y += 6.5;
        });

        doc.setFillColor(236, 253, 245);
        doc.rect(14, y, 182, 6.5, "F");
        doc.setDrawColor(52, 211, 153);
        doc.rect(14, y, 182, 6.5, "S");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(7);
        doc.setTextColor(4, 120, 87);
        doc.text(`Subtotal Fração ${f.fracao_nome} (${avisosFracao.length} meses em dívida)`, 17, y + 4.3);
        doc.text(`Mensal: ${subtotalMensal.toFixed(2)}€`, 108, y + 4.3);
        doc.text(`FCR: ${subtotalFcr.toFixed(2)}€`, 140, y + 4.3);
        doc.text(`Total: ${(subtotalMensal + subtotalFcr).toFixed(2)}€`, 165, y + 4.3);
        y += 9;
      });

      totalQuotas = totalGeralMensal + totalGeralFcr;
      totalDividas = totalGeralMensal + totalGeralFcr;

      if (y > 260) {
        doc.addPage();
        y = addPdfHeaderWithLogo(doc);
      }
      doc.setFillColor(15, 23, 42);
      doc.rect(14, y, 182, 9, "F");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8);
      doc.setTextColor(255, 255, 255);
      doc.text(`TOTAL GERAL EM DÍVIDA (${scopeFracoes.length} FRAÇÃO/ÕES)`, 17, y + 5.8);
      doc.text(`Quota Mensal: ${totalGeralMensal.toFixed(2)}€`, 95, y + 5.8);
      doc.text(`FCR: ${totalGeralFcr.toFixed(2)}€`, 145, y + 5.8);
      doc.text(`Total: ${(totalGeralMensal + totalGeralFcr).toFixed(2)}€`, 170, y + 5.8);
      y += 16;
    } else if (opts.tipoRelatorio === "debitos_incumprimento") {
      // Discriminação de cada quota ordinária e/ou extraordinária em atraso
      // por fração, com mora em dias — antes este relatório caía no branch
      // genérico e só mostrava um total agregado por fração (debt), sem
      // indicar quais parcelas, de que tipo, nem há quanto tempo estavam
      // vencidas.
      const hoje = new Date();
      let totalGeralMensal = 0;
      let totalGeralFcr = 0;
      let fracoesComDivida = 0;

      scopeFracoes.forEach((f) => {
        // getPendentesReaisDaFracao (não um filtro simples de estado) — a
        // mesma fonte usada no Mapa de Pagamentos/Relatórios de Dívidas, para
        // este relatório nunca mais mostrar um total diferente do resto da
        // app: deduplica o caso de um mês já pago por antecipação que
        // coexiste com a emissão mensal regular do mesmo mês ainda Pendente.
        const avisosFracao = getPendentesReaisDaFracao(opts.avisosList || [], f.id_fracao)
          .sort((a: any, b: any) => new Date(a.vencimento).getTime() - new Date(b.vencimento).getTime());

        if (avisosFracao.length === 0) return;
        fracoesComDivida++;

        if (y > 250) {
          doc.addPage();
          y = addPdfHeaderWithLogo(doc);
        }

        doc.setFillColor(127, 29, 29);
        doc.rect(14, y, 182, 7, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(7.5);
        doc.setTextColor(255, 255, 255);
        doc.text(`FRAÇÃO ${f.fracao_nome} — ${f.proprietario?.nome || "Proprietário"} (${avisosFracao.length} parcela/s em incumprimento)`, 17, y + 4.8);
        y += 7;

        doc.setFillColor(226, 232, 240);
        doc.rect(14, y, 182, 6, "F");
        doc.setDrawColor(203, 213, 225);
        doc.rect(14, y, 182, 6, "S");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(6.5);
        doc.setTextColor(15, 23, 42);
        doc.text("VENCIMENTO", 17, y + 4);
        doc.text("TIPO", 55, y + 4);
        doc.text("QUOTA MENSAL", 90, y + 4);
        doc.text("FCR", 122, y + 4);
        doc.text("MORA", 142, y + 4);
        doc.text("TOTAL / ESTADO", 165, y + 4);
        y += 6;

        let subtotalMensal = 0;
        let subtotalFcr = 0;

        avisosFracao.forEach((a: any, idx: number) => {
          if (y > 270) {
            doc.addPage();
            y = addPdfHeaderWithLogo(doc);
          }
          const fcr = Number(a.valor_fundo_reserva) || 0;
          const mensal = Number(a.valor) - fcr;
          subtotalMensal += mensal;
          subtotalFcr += fcr;
          totalGeralMensal += mensal;
          totalGeralFcr += fcr;

          const venc = new Date(a.vencimento);
          const diasAtraso = !isNaN(venc.getTime()) ? Math.max(0, Math.floor((hoje.getTime() - venc.getTime()) / 86400000)) : 0;

          const rowBg = idx % 2 === 0 ? 255 : 248;
          doc.setFillColor(rowBg, rowBg, rowBg);
          doc.rect(14, y, 182, 6.5, "F");
          doc.setDrawColor(226, 232, 240);
          doc.rect(14, y, 182, 6.5, "S");

          doc.setFont("helvetica", "normal");
          doc.setFontSize(7);
          doc.setTextColor(15, 23, 42);
          doc.text(!isNaN(venc.getTime()) ? venc.toLocaleDateString("pt-PT") : "—", 17, y + 4.3);
          doc.setFontSize(6.5);
          doc.setTextColor(71, 85, 105);
          doc.text(a.tipo?.includes("Extraordinária") ? "Extraordinária" : "Ordinária", 55, y + 4.3);
          doc.setTextColor(15, 23, 42);
          doc.text(`${mensal.toFixed(2)}€`, 90, y + 4.3);
          doc.text(`${fcr.toFixed(2)}€`, 122, y + 4.3);
          doc.setFont("helvetica", "bold");
          doc.setTextColor(diasAtraso > 0 ? 220 : 100, diasAtraso > 0 ? 38 : 116, diasAtraso > 0 ? 38 : 139);
          doc.text(diasAtraso > 0 ? `${diasAtraso}d` : "—", 142, y + 4.3);
          doc.setTextColor(220, 38, 38);
          doc.text(`${Number(a.valor).toFixed(2)}€ (${a.estado})`, 165, y + 4.3);

          y += 6.5;
        });

        doc.setFillColor(254, 242, 242);
        doc.rect(14, y, 182, 6.5, "F");
        doc.setDrawColor(248, 113, 113);
        doc.rect(14, y, 182, 6.5, "S");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(7);
        doc.setTextColor(185, 28, 28);
        doc.text(`Subtotal Fração ${f.fracao_nome}`, 17, y + 4.3);
        doc.text(`Mensal: ${subtotalMensal.toFixed(2)}€`, 90, y + 4.3);
        doc.text(`FCR: ${subtotalFcr.toFixed(2)}€`, 122, y + 4.3);
        doc.text(`Total: ${(subtotalMensal + subtotalFcr).toFixed(2)}€`, 165, y + 4.3);
        y += 9;
      });

      totalQuotas = totalGeralMensal + totalGeralFcr;
      totalDividas = totalGeralMensal + totalGeralFcr;

      if (y > 260) {
        doc.addPage();
        y = addPdfHeaderWithLogo(doc);
      }

      if (fracoesComDivida === 0) {
        doc.setFillColor(240, 253, 244);
        doc.rect(14, y, 182, 9, "F");
        doc.setDrawColor(52, 211, 153);
        doc.rect(14, y, 182, 9, "S");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.setTextColor(5, 150, 105);
        doc.text("Sem quotas em incumprimento no âmbito selecionado — situação regularizada.", 17, y + 5.8);
        y += 16;
      } else {
        doc.setFillColor(127, 29, 29);
        doc.rect(14, y, 182, 9, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.setTextColor(255, 255, 255);
        doc.text(`TOTAL GERAL EM INCUMPRIMENTO (${fracoesComDivida} FRAÇÃO/ÕES)`, 17, y + 5.8);
        doc.text(`Mensal: ${totalGeralMensal.toFixed(2)}€`, 95, y + 5.8);
        doc.text(`FCR: ${totalGeralFcr.toFixed(2)}€`, 145, y + 5.8);
        doc.text(`Total: ${(totalGeralMensal + totalGeralFcr).toFixed(2)}€`, 170, y + 5.8);
        y += 16;
      }
    } else if (opts.tipoRelatorio === "balancete") {
      // Discriminação de cada movimento real (Receita/Despesa) — antes este
      // relatório caía no branch genérico de frações e nem sequer mostrava
      // movimentos, só a quota mensal teórica por fração. "movimentosList"
      // chega sem filtro de prédio (App.tsx passa a lista completa), por
      // isso filtra-se sempre por id_predio aqui.
      const movimentosScope = (opts.movimentosList || [])
        .filter((m: any) => m.id_predio === opts.predio.id_predio)
        .filter((m: any) => opts.ambito === "FRACAO" && targetFracao ? m.id_fracao === targetFracao.id_fracao : true)
        .sort((a: any, b: any) => new Date(a.data).getTime() - new Date(b.data).getTime());

      doc.setFillColor(226, 232, 240);
      doc.rect(14, y, 182, 7, "F");
      doc.setDrawColor(203, 213, 225);
      doc.rect(14, y, 182, 7, "S");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(6.5);
      doc.setTextColor(15, 23, 42);
      doc.text("DATA", 17, y + 4.5);
      doc.text("TIPO", 38, y + 4.5);
      doc.text("CATEGORIA", 55, y + 4.5);
      doc.text("DESCRIÇÃO", 85, y + 4.5);
      doc.text("FRAÇÃO", 150, y + 4.5);
      doc.text("VALOR", 172, y + 4.5);
      y += 7;

      let totalReceitas = 0;
      let totalDespesas = 0;

      movimentosScope.forEach((m: any, idx: number) => {
        if (y > 265) {
          doc.addPage();
          y = addPdfHeaderWithLogo(doc);
        }
        const isReceita = m.tipo === "Receita";
        if (isReceita) totalReceitas += Number(m.valor); else totalDespesas += Number(m.valor);

        const rowBg = idx % 2 === 0 ? 255 : 248;
        doc.setFillColor(rowBg, rowBg, rowBg);
        doc.rect(14, y, 182, 7, "F");
        doc.setDrawColor(226, 232, 240);
        doc.rect(14, y, 182, 7, "S");

        doc.setFont("helvetica", "normal");
        doc.setFontSize(6.5);
        doc.setTextColor(15, 23, 42);
        doc.text(new Date(m.data).toLocaleDateString("pt-PT"), 17, y + 4.6);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(isReceita ? 5 : 220, isReceita ? 150 : 38, isReceita ? 105 : 38);
        doc.text(m.tipo, 38, y + 4.6);
        doc.setFont("helvetica", "normal");
        doc.setTextColor(71, 85, 105);
        doc.text(String(m.categoria || "—").slice(0, 22), 55, y + 4.6);
        doc.setTextColor(15, 23, 42);
        doc.text(String(m.descricao || "—").slice(0, 44), 85, y + 4.6);
        const fracaoAssoc = m.id_fracao ? (scopeFracoes.find((f: any) => f.id_fracao === m.id_fracao)?.fracao_nome || "—") : "Geral";
        doc.text(fracaoAssoc, 150, y + 4.6);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(isReceita ? 5 : 220, isReceita ? 150 : 38, isReceita ? 105 : 38);
        doc.text(`${isReceita ? "+" : "-"}${Number(m.valor).toFixed(2)}€`, 172, y + 4.6);

        y += 7;
      });

      if (movimentosScope.length === 0) {
        doc.setFont("helvetica", "italic");
        doc.setFontSize(7);
        doc.setTextColor(100, 116, 139);
        doc.text("Sem movimentos registados no âmbito/exercício selecionado.", 17, y + 5);
        y += 9;
      }

      totalQuotas = totalReceitas;
      totalDividas = totalDespesas;

      if (y > 260) {
        doc.addPage();
        y = addPdfHeaderWithLogo(doc);
      }
      doc.setFillColor(236, 253, 245);
      doc.rect(14, y, 182, 9, "F");
      doc.setDrawColor(52, 211, 153);
      doc.rect(14, y, 182, 9, "S");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8);
      doc.setTextColor(4, 120, 87);
      doc.text(`RECEITAS: ${totalReceitas.toFixed(2)}€`, 17, y + 5.5);
      doc.setTextColor(220, 38, 38);
      doc.text(`DESPESAS: ${totalDespesas.toFixed(2)}€`, 85, y + 5.5);
      const saldoBalancete = totalReceitas - totalDespesas;
      doc.setTextColor(saldoBalancete >= 0 ? 5 : 220, saldoBalancete >= 0 ? 150 : 38, saldoBalancete >= 0 ? 105 : 38);
      doc.text(`SALDO: ${saldoBalancete.toFixed(2)}€ (${movimentosScope.length} mov.)`, 150, y + 5.5);
      y += 16;
    } else {

    // Build Table Header
    doc.setFillColor(226, 232, 240);
    doc.rect(14, y, 182, 7, "F");
    doc.setDrawColor(203, 213, 225);
    doc.rect(14, y, 182, 7, "S");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(7);
    doc.setTextColor(15, 23, 42);
    doc.text("FRAÇÃO", 17, y + 4.5);
    doc.text("PROPRIETÁRIO / CONTACTO", 45, y + 4.5);
    doc.text("PERMILAGEM", 110, y + 4.5);
    doc.text("QUOTA MENSAL", 140, y + 4.5);
    doc.text("ESTADO / SALDO", 170, y + 4.5);

    y += 7;

    scopeFracoes.forEach((f, idx) => {
      if (y > 265) {
        doc.addPage();
        y = addPdfHeaderWithLogo(doc);
      }

      const rowBg = idx % 2 === 0 ? 255 : 248;
      doc.setFillColor(rowBg, rowBg, rowBg);
      doc.rect(14, y, 182, 8, "F");
      doc.setDrawColor(226, 232, 240);
      doc.rect(14, y, 182, 8, "S");

      const quotaVal = ((opts.predio.orcamento_anual || 12000) * (f.permilagem / 1000) / 12);
      totalQuotas += quotaVal;

      const debt = getPendentesReaisDaFracao(opts.avisosList || [], f.id_fracao).reduce((acc, c) => acc + (Number(c.valor) - (Number(c.valor_pago) || 0)), 0);
      totalDividas += debt;

      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      doc.setTextColor(15, 23, 42);
      doc.text(`Fração ${f.fracao_nome} (${f.piso})`, 17, y + 5);

      doc.setFont("helvetica", "normal");
      doc.setFontSize(7);
      doc.text(`${f.proprietario.nome} (${f.proprietario.tlm || f.proprietario.email})`, 45, y + 5);
      doc.text(`${f.permilagem}‰`, 110, y + 5);
      doc.text(`${quotaVal.toFixed(2)}€`, 140, y + 5);

      if (debt > 0) {
        doc.setFont("helvetica", "bold");
        doc.setTextColor(220, 38, 38);
        doc.text(`Em Dívida (${debt.toFixed(2)}€)`, 170, y + 5);
      } else {
        doc.setFont("helvetica", "bold");
        doc.setTextColor(5, 150, 105);
        doc.text("Regularizado", 170, y + 5);
      }

      y += 8;
    });

    // Summary Totals Row
    y += 2;
    doc.setFillColor(236, 253, 245);
    doc.rect(14, y, 182, 9, "F");
    doc.setDrawColor(52, 211, 153);
    doc.rect(14, y, 182, 9, "S");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(4, 120, 87);
    doc.text(`TOTAL SUMÁRIO (${scopeFracoes.length} FRAÇÃO/ÕES)`, 17, y + 5.5);
    doc.text(`Total Quotas: ${totalQuotas.toFixed(2)}€/mês`, 110, y + 5.5);

    if (totalDividas > 0) {
      doc.setTextColor(220, 38, 38);
      doc.text(`Total em Atraso: ${totalDividas.toFixed(2)}€`, 160, y + 5.5);
    } else {
      doc.setTextColor(5, 150, 105);
      doc.text(`Total em Atraso: 0.00€`, 160, y + 5.5);
    }

    y += 16;
    }

    // Bloco de código de verificação digital real (hash SHA-256 do conteúdo do relatório) + campo para assinatura física
    if (opts.incluirAssinatura && y < 250) {
      const timestampEmissao = new Date();
      const hashBuffer = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(`${opts.predio.nome}|${opts.tipoRelatorio}|${opts.ambito}|${opts.exercicio}|${totalQuotas}|${totalDividas}|${timestampEmissao.toISOString()}`)
      );
      const codigoVerificacao = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 16).toUpperCase();

      doc.setDrawColor(203, 213, 225);
      doc.rect(14, y, 182, 23, "S");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7);
      doc.setTextColor(100, 116, 139);
      doc.text("EMISSÃO OFICIAL DA ADMINISTRAÇÃO DO CONDOMÍNIO", 18, y + 4.5);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(6.5);
      doc.text(`Plataforma CondoManager AI — Edifício ${opts.predio.nome}`, 18, y + 9);
      doc.text(`Emitido em: ${timestampEmissao.toLocaleString("pt-PT")}`, 18, y + 13.5);
      doc.setFont("helvetica", "bold");
      doc.text(`Código de Verificação: ${codigoVerificacao}`, 18, y + 18.5);

      doc.setFont("helvetica", "bold");
      doc.text("ASSINATURA DA ADMINISTRAÇÃO", 130, y + 4.5);

      // Assinatura digital real quando guardada em predio.patrimonio.assinatura_admin_base64
      // (mesmo padrão já usado em recibos, notas de cobrança e correspondência
      // de sinistros) — antes este relatório ignorava-a sempre e só desenhava
      // um traço em branco, mesmo quando a administração já a tinha carregado.
      const assinaturaAdminRelatorio = (opts.predio?.patrimonio as any)?.assinatura_admin_base64;
      let assinaturaRelatorioDesenhada = false;
      if (assinaturaAdminRelatorio && String(assinaturaAdminRelatorio).startsWith("data:image")) {
        try {
          doc.addImage(assinaturaAdminRelatorio, "PNG", 130, y + 6, 45, 11);
          assinaturaRelatorioDesenhada = true;
        } catch (e) {
          console.warn("Não foi possível incluir a assinatura digital no relatório:", e);
        }
      }
      if (!assinaturaRelatorioDesenhada) {
        doc.setFont("helvetica", "italic");
        doc.text("__________________________________", 130, y + 15.5);
      } else {
        doc.setDrawColor(203, 213, 225);
        doc.line(130, y + 18, 175, y + 18);
      }
    }

    const blob = doc.output("blob");
    downloadBlob(blob, `Relatorio_${opts.tipoRelatorio}_${opts.ambito}_${opts.predio.nome.replace(/\s+/g, "_")}.pdf`);
  } catch (err) {
    console.error("Erro ao gerar relatório PDF dinâmico:", err);
  }
}

export function downloadFichaCondominoPreenchidaPDF(predioNome: string = "Condomínio Activo", fracao: any) {
  try {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    doc.setLanguage("pt");

    // Top Header: Logo centered at top (NO BARS)
    let y = addPdfHeaderWithLogo(doc);

    const prop = fracao?.proprietario || {};
    const inq = fracao?.inquilino || {};
    const coprop = fracao?.proprietarios_adicionais?.[0] || {};

    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text(`FICHA DE REGISTO PREENCHIDA — FRAÇÃO ${fracao?.fracao_nome || "A"} (${fracao?.piso || ""})`, 105, y, { align: "center" });
    y += 7;

    doc.setFillColor(248, 250, 252);
    doc.rect(14, y, 182, 10, "F");
    doc.setDrawColor(203, 213, 225);
    doc.rect(14, y, 182, 10, "S");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`Morada do Edifício: ${predioNome} | Permilagem: ${fracao?.permilagem || 0}‰ | Tipologia: ${fracao?.tipologia || "Residencial"}`, 18, y + 6.5);

    y += 15;

    const renderBoxValue = (title: string, fields: { label: string; val: string; widthPct?: number }[]) => {
      if (title) {
        y += 4;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(9.5);
        doc.setTextColor(4, 120, 87);
        doc.text(title, 14, y);
        y += 5;
      }

      doc.setDrawColor(203, 213, 225);
      doc.setFillColor(248, 250, 252);

      let currentX = 14;
      const totalWidth = 182;

      fields.forEach(f => {
        const fieldW = (f.widthPct || 100) * totalWidth / 100;
        doc.rect(currentX, y, fieldW, 12, "S");

        doc.setFont("helvetica", "bold");
        doc.setFontSize(7);
        doc.setTextColor(100, 116, 139);
        doc.text(f.label.toUpperCase(), currentX + 3, y + 4);

        doc.setFont("helvetica", "bold");
        doc.setFontSize(8.5);
        doc.setTextColor(15, 23, 42);
        doc.text(f.val || "—", currentX + 3, y + 9);

        currentX += fieldW;
      });

      y += 12;
    };

    renderBoxValue("1. DADOS DE IDENTIFICAÇÃO DA FRAÇÃO", [
      { label: "Morada do Edifício", val: predioNome, widthPct: 35 },
      { label: "Piso", val: fracao?.piso || "N/A", widthPct: 15 },
      { label: "Letra / Designação", val: fracao?.fracao_nome || "N/A", widthPct: 20 },
      { label: "Permilagem Legal (‰)", val: `${fracao?.permilagem || 0}‰`, widthPct: 15 },
      { label: "Tipologia", val: fracao?.tipologia || "T2", widthPct: 15 }
    ]);

    renderBoxValue("2. PROPRIETÁRIO PRINCIPAL REGISTADO", [
      { label: "Nome Completo *", val: prop.nome || "Não atribuído", widthPct: 50 },
      { label: "NIF Fiscal *", val: prop.nif || "—", widthPct: 25 },
      { label: "Telemóvel *", val: prop.tlm || "—", widthPct: 25 }
    ]);

    renderBoxValue("", [
      { label: "E-mail Oficial *", val: prop.email || "—", widthPct: 35 },
      { label: "IBAN de Origem", val: prop.iban || "—", widthPct: 40 },
      { label: "Data de Nascimento", val: prop.data_nascimento || "—", widthPct: 25 }
    ]);

    renderBoxValue("", [
      { label: "Titular da Conta Bancária", val: prop.titular_conta || prop.nome || "—", widthPct: 40 },
      { label: "Entidade Bancária", val: prop.entidade_bancaria || "—", widthPct: 35 },
      { label: "Fotografia de Perfil", val: prop.foto ? "📷 Foto Carregada" : "Sem foto", widthPct: 25 }
    ]);

    const contasAdicionais = prop.contas_bancarias_adicionais || [];
    if (contasAdicionais.length > 0) {
      contasAdicionais.forEach((conta, idx) => {
        renderBoxValue(idx === 0 ? "2b. CONTAS BANCÁRIAS ADICIONAIS (usadas na conciliação de pagamentos)" : "", [
          { label: `IBAN Adicional #${idx + 1}`, val: conta.iban || "—", widthPct: 40 },
          { label: "Titular", val: conta.titular || "—", widthPct: 35 },
          { label: "Banco", val: conta.entidade_bancaria || "—", widthPct: 25 }
        ]);
      });
    }

    renderBoxValue("3. COPROPRIETÁRIOS ADICIONAIS", [
      { label: "Nome do Coproprietário", val: coprop.nome || "Nenhum coproprietário adicional", widthPct: 35 },
      { label: "NIF Fiscal", val: coprop.nif || "—", widthPct: 16 },
      { label: "E-mail", val: coprop.email || "—", widthPct: 19 },
      { label: "Telemóvel", val: coprop.tlm || "—", widthPct: 15 },
      { label: "Data de Nascimento", val: coprop.data_nascimento || "—", widthPct: 15 }
    ]);

    renderBoxValue("4. FRAÇÃO ARRENDADA? (DADOS DO ARRENDATÁRIO / INQUILINO)", [
      { label: "Fração Arrendada?", val: fracao?.is_arrendada ? "SIM (Arrendada)" : "NÃO (Ocupada pelo Proprietário)", widthPct: 35 },
      { label: "Nome Completo do Arrendatário / Inquilino", val: fracao?.is_arrendada ? inq.nome || "Inquilino Registado" : "N/A", widthPct: 65 }
    ]);

    if (fracao?.is_arrendada) {
      renderBoxValue("", [
        { label: "NIF Fiscal do Arrendatário", val: inq.nif || "—", widthPct: 20 },
        { label: "E-mail do Arrendatário", val: inq.email || "—", widthPct: 32 },
        { label: "Telemóvel do Arrendatário", val: inq.tlm || "—", widthPct: 28 },
        { label: "Data de Nascimento", val: inq.data_nascimento || "—", widthPct: 20 }
      ]);

      renderBoxValue("", [
        { label: "Morada de Residência Alternativa do Proprietário (Se Arrendada)", val: prop.morada_alternativa || "Registada no sistema", widthPct: 100 }
      ]);
    }

    // RGPD Statement
    y += 6;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(4, 120, 87);
    doc.text("5. CONSENTIMENTO RGPD & REGISTO DIGITAL", 14, y);
    y += 4;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.8);
    doc.setTextColor(51, 65, 85);
    doc.text("Ficha de cadastro registada e validada digitalmente na plataforma CondoManager AI em conformidade com o RGPD (UE 2016/679). Os dados constantes deste documento encontram-se encriptados e arquivados no registo oficial do edifício.", 14, y);

    const blob = doc.output("blob");
    downloadBlob(blob, `Ficha_Cadastro_Fracao_${fracao?.fracao_nome || "A"}.pdf`);
  } catch (err) {
    console.error("Erro ao gerar Ficha Preenchida PDF:", err);
  }
}

export function downloadListaCondominosPDF(predioNome: string = "Condomínio Activo", fracoes: any[]) {
  try {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    doc.setLanguage("pt");

    // Top Header: Logo centered at top (NO BARS)
    let y = addPdfHeaderWithLogo(doc);

    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text(`REGISTO GERAL DE CONDÓMINOS & FRAÇÕES — ${predioNome}`, 105, y, { align: "center" });
    y += 7;

    doc.setFillColor(248, 250, 252);
    doc.rect(14, y, 182, 14, "F");
    doc.setDrawColor(203, 213, 225);
    doc.rect(14, y, 182, 14, "S");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.text(`Total de Frações Autónomas: ${fracoes?.length || 0}`, 18, y + 5);
    const sumPerm = (fracoes || []).reduce((acc, f) => acc + (f.permilagem || 0), 0);
    doc.text(`Total Permilagem Legal: ${sumPerm}‰ | Data de Emissão: ${new Date().toLocaleDateString('pt-PT')}`, 18, y + 10);

    y += 20;

    doc.setFillColor(4, 120, 87);
    doc.rect(14, y, 182, 8, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.text("FRAÇÃO", 18, y + 5.5);
    doc.text("PISO", 38, y + 5.5);
    doc.text("PERM.", 65, y + 5.5);
    doc.text("PROPRIETÁRIO / CONDÓMINO", 85, y + 5.5);
    doc.text("CONTACTO / E-MAIL", 145, y + 5.5);

    y += 8;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);

    (fracoes || []).forEach((f, idx) => {
      if (y > 270) {
        doc.addPage();
        y = 20;
        doc.setFillColor(4, 120, 87);
        doc.rect(14, y, 182, 8, "F");
        doc.setTextColor(255, 255, 255);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.text("FRAÇÃO", 18, y + 5.5);
        doc.text("PISO", 38, y + 5.5);
        doc.text("PERM.", 65, y + 5.5);
        doc.text("PROPRIETÁRIO / CONDÓMINO", 85, y + 5.5);
        doc.text("CONTACTO / E-MAIL", 145, y + 5.5);
        y += 8;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8);
        doc.setTextColor(15, 23, 42);
      }

      if (idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(14, y, 182, 8, "F");
      }
      doc.setDrawColor(226, 232, 240);
      doc.rect(14, y, 182, 8, "S");

      doc.setFont("helvetica", "bold");
      doc.text(f.fracao_nome || "-", 18, y + 5.5);
      doc.setFont("helvetica", "normal");
      doc.text(f.piso || "-", 38, y + 5.5);
      doc.text(`${f.permilagem || 0}‰`, 65, y + 5.5);
      
      const propName = f.proprietario?.nome || "Sem proprietário";
      const truncatedProp = propName.length > 28 ? propName.substring(0, 26) + "..." : propName;
      doc.text(truncatedProp, 85, y + 5.5);

      const contact = f.proprietario?.email || f.proprietario?.telefone || "—";
      const truncatedContact = contact.length > 25 ? contact.substring(0, 23) + "..." : contact;
      doc.text(truncatedContact, 145, y + 5.5);

      y += 8;
    });

    y += 6;
    if (y > 270) { doc.addPage(); y = 20; }
    doc.setDrawColor(4, 120, 87);
    doc.line(14, y, 196, y);
    y += 5;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(4, 120, 87);
    doc.text("CONDOMANAGER AI - REGISTO OFICIAL DO EDIFÍCIO EM PDF", 105, y, { align: "center" });

    const blob = doc.output("blob");
    downloadBlob(blob, "Lista_Condominos_Preenchida_Geral.pdf");
  } catch (err) {
    console.error("Erro ao gerar Lista de Condóminos PDF:", err);
  }
}

// Escolhe o IBAN certo consoante o tipo de aviso/recibo: Quota Ordinária e
// Fundo Comum de Reserva usam a conta corrente principal (is_principal),
// Quota Extraordinária usa a conta de poupança/obras (a outra) — mantém a
// mesma lógica em server/lib/cronService.js (backend, sem poder partilhar
// o import direto), sincronizadas para nunca divergirem.
export function escolherIbanContaPorTipo(contas: { iban: string; is_principal?: boolean }[] | undefined | null, tipoAviso: string): string {
  if (!contas || contas.length === 0) return "";
  const ehExtraordinaria = (tipoAviso || "").toLowerCase().includes("extra");
  const contaPrincipal = contas.find(c => c.is_principal);
  const contaSecundaria = contas.find(c => !c.is_principal);
  if (ehExtraordinaria) return (contaSecundaria || contaPrincipal || contas[0])?.iban || "";
  return (contaPrincipal || contas[0])?.iban || "";
}

// Fórmula de rateio do orçamento anual por fração (permilagem × rate), com
// um coeficiente real para lojas comerciais com acesso direto pelo exterior
// — estas não têm, na prática, nenhuma isenção legal fixa (a lei, art.º
// 1424º CC, só isenta especificamente despesas de ascensor). Este valor
// (45,28%) foi reverse-engineered a partir do quadro de quotas real
// historicamente praticado neste condomínio (confirmado com o
// administrador, bate a 1 cêntimo ou exato em 17 de 17 frações). Mantém a
// mesma lógica em server/lib/rateio.js (backend, sem poder partilhar o
// import direto), sincronizadas para nunca divergirem. Fonte única no lado
// do cliente — antes replicada em GestaoQuotasOrcamento.tsx (×2),
// GestaoEmissao.tsx e ConfiguracaoArranqueSaldos.tsx.
export const COEF_LOJA_EXTERIOR = 0.4528;

export function isLojaExterior(f: Fracao): boolean {
  return f.tipologia === "Loja Comercial" && (f.tipo_access || "").includes("Exterior");
}

export function calcularRatesPredio(predio: Predio, fracoes: Fracao[]): { orcamentoAnual: number; rateNormal: number; rateLoja: number } {
  const orcamentoAnual = Number((predio.patrimonio as any)?.orcamento_anual || 0);
  const orcamentoMensal = orcamentoAnual / 12;
  let permilagemLoja = 0;
  fracoes.forEach(f => { if (isLojaExterior(f)) permilagemLoja += f.permilagem; });
  const permilagemNormal = 1000 - permilagemLoja;
  const denominador = permilagemNormal + permilagemLoja * COEF_LOJA_EXTERIOR;
  const rateNormal = denominador > 0 ? orcamentoMensal / denominador : 0;
  const rateLoja = rateNormal * COEF_LOJA_EXTERIOR;
  return { orcamentoAnual, rateNormal, rateLoja };
}

export function calcularQuotaOrdinariaFracao(f: Fracao, rates: { rateNormal: number; rateLoja: number }): number {
  return Math.round(f.permilagem * (isLojaExterior(f) ? rates.rateLoja : rates.rateNormal) * 100) / 100;
}

// Procura a localidade a partir de um código postal português (formato
// "XXXX-XXX") usando a API pública gratuita geoapi.pt — usada para
// preenchimento automático de localidade em moradas (ex: morada alternativa
// do proprietário). Devolve null se o formato for inválido, a API falhar,
// ou não encontrar correspondência (nunca lança erro).
export async function procurarLocalidadePorCodigoPostal(codigoPostal: string): Promise<string | null> {
  const cpLimpo = (codigoPostal || "").trim();
  if (!/^\d{4}-\d{3}$/.test(cpLimpo)) return null;
  try {
    // Sem o cabeçalho Accept explícito, a geoapi.pt devolve a página HTML de
    // apresentação em vez do JSON — o resp.json() falhava sempre em silêncio.
    const resp = await fetch(`https://geoapi.pt/cp/${cpLimpo}`, {
      headers: { Accept: "application/json" }
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    return data?.Distrito && data?.Concelho
      ? (data?.text || data?.Localidade || `${data.Concelho}`)
      : (data?.text || data?.Localidade || null);
  } catch {
    return null;
  }
}

// Separa uma morada alternativa gravada como string única (formato usado em
// toda a app: "Rua X, nº Y, 1234-567 Localidade") nos 3 campos estruturados
// do formulário — parse best-effort, usado só para pré-preencher o
// formulário de edição a partir de dados já existentes; a gravação volta a
// juntar tudo na mesma string via combinarMoradaAlternativa, mantendo
// compatibilidade total com o resto da app, que continua a ler uma string.
export function separarMoradaAlternativa(moradaCompleta?: string | null): { morada: string; codigoPostal: string; localidade: string } {
  if (!moradaCompleta) return { morada: "", codigoPostal: "", localidade: "" };
  const match = moradaCompleta.match(/(\d{4}-\d{3})\s*(.*)$/);
  if (!match) return { morada: moradaCompleta.trim(), codigoPostal: "", localidade: "" };
  const codigoPostal = match[1];
  const localidade = match[2].trim();
  const morada = moradaCompleta.slice(0, match.index).replace(/,\s*$/, "").trim();
  return { morada, codigoPostal, localidade };
}

export function combinarMoradaAlternativa(morada: string, codigoPostal: string, localidade: string): string {
  const partes = [morada.trim(), [codigoPostal.trim(), localidade.trim()].filter(Boolean).join(" ")].filter(Boolean);
  return partes.join(", ");
}

// PDF da tabela dinâmica de "Proprietários Registados" (Gestão de Frações)
// — recebe já a lista filtrada (por fração, texto de pesquisa, inquilino),
// para o PDF refletir exatamente os filtros ativos no ecrã.
export function downloadProprietariosFiltradosPDF(predioNome: string, proprietarios: (Proprietario & { fracao_nome?: string })[]) {
  try {
    const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
    doc.setLanguage("pt");
    let y = addPdfHeaderWithLogo(doc);

    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text(`PROPRIETÁRIOS REGISTADOS — ${predioNome}`, 148, y, { align: "center" });
    y += 6;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    doc.text(`Total: ${proprietarios.length} | Emitido em ${new Date().toLocaleDateString("pt-PT")}`, 148, y, { align: "center" });
    y += 8;

    const cols = [
      { label: "PROPRIETÁRIO", x: 14, w: 55 },
      { label: "NIF", x: 69, w: 25 },
      { label: "E-MAIL", x: 94, w: 60 },
      { label: "TELEMÓVEL", x: 154, w: 30 },
      { label: "ADMIN.", x: 184, w: 20 },
      { label: "NOTIFICAÇÃO", x: 204, w: 35 },
      { label: "FRAÇÃO", x: 239, w: 40 }
    ];

    const desenharCabecalho = () => {
      doc.setFillColor(4, 120, 87);
      doc.rect(14, y, 265, 7, "F");
      doc.setTextColor(255, 255, 255);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      cols.forEach(c => doc.text(c.label, c.x + 2, y + 4.8));
      y += 7;
    };

    desenharCabecalho();
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(15, 23, 42);

    proprietarios.forEach((p, idx) => {
      if (y > 190) {
        doc.addPage();
        y = 20;
        desenharCabecalho();
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.5);
        doc.setTextColor(15, 23, 42);
      }
      if (idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(14, y, 265, 7, "F");
      }
      doc.setDrawColor(226, 232, 240);
      doc.rect(14, y, 265, 7, "S");

      const truncar = (s: string, n: number) => (s && s.length > n ? s.slice(0, n - 1) + "…" : s || "—");
      doc.text(truncar(p.nome, 32), 16, y + 4.8);
      doc.text(truncar(p.nif || "—", 15), 71, y + 4.8);
      doc.text(truncar(p.email || "—", 38), 96, y + 4.8);
      doc.text(truncar(p.tlm || "—", 18), 156, y + 4.8);
      doc.text(p.administrador_interno === "Sim" ? "Sim" : "Não", 186, y + 4.8);
      doc.text((p.notificacao_preferencial || "").includes("Digital") ? "Digital" : "Postal", 206, y + 4.8);
      doc.text(truncar(p.fracao_nome || "—", 24), 241, y + 4.8);

      y += 7;
    });

    const blob = doc.output("blob");
    downloadBlob(blob, `Proprietarios_Registados_${predioNome.replace(/\s+/g, "_")}.pdf`);
  } catch (err) {
    console.error("Erro ao gerar PDF de Proprietários Registados:", err);
  }
}

export function formatQuotaReceiptNumber(identifier: string | number): string {
  if (!identifier) return "BR2 00001";
  const str = String(identifier);
  const digits = str.replace(/\D/g, "");
  if (digits) {
    const num = parseInt(digits, 10);
    return `BR2 ${String(num).padStart(5, "0")}`;
  }
  return `BR2 00001`;
}

// Uma linha do Relatório de Recibos/Notas de Cobrança Emitidos — cada aviso
// vira uma ou duas linhas (Quota Mensal + Fundo de Reserva em linhas
// separadas, quando o aviso discrimina FCR), com o nº de recibo, data de
// emissão e data limite de pagamento pedidos no relatório.
export interface LinhaReciboEmitido {
  fracao_nome: string;
  proprietario_nome: string;
  numero_recibo: string;
  tipo: string; // "Quota Ordinária" | "Quota Extraordinária"
  parcela: string; // "Quota Mensal" | "Fundo de Reserva" | "Quota Extraordinária"
  data_emissao: string;
  data_limite_pagamento: string;
  valor: number;
  estado: string;
}

// Constrói as linhas do relatório a partir dos avisos reais — Quotas
// Ordinárias e Quotas Extraordinárias têm sequências de numeração próprias
// e independentes (prefixo BR2 e BR2-EXT), tal como pedido, ordenadas por
// data de emissão para a numeração fazer sentido cronologicamente.
export function construirLinhasRecibosEmitidos(fracoes: Fracao[], avisos: Aviso[]): LinhaReciboEmitido[] {
  const linhas: LinhaReciboEmitido[] = [];
  const nomeFracao = (idFracao: string) => fracoes.find(f => f.id_fracao === idFracao)?.fracao_nome || idFracao;
  const nomeProprietario = (aviso: Aviso) => aviso.proprietario_nome || fracoes.find(f => f.id_fracao === aviso.id_fracao)?.proprietario?.nome || "—";

  const ehExtra = (a: Aviso) => (a.tipo || "").toLowerCase().includes("extra");
  const ordinarios = avisos.filter(a => !ehExtra(a)).slice().sort((a, b) => a.data.localeCompare(b.data));
  const extras = avisos.filter(ehExtra).slice().sort((a, b) => a.data.localeCompare(b.data));

  ordinarios.forEach((a, idx) => {
    const numero = `BR2 ${String(idx + 1).padStart(5, "0")}`;
    const temFCR = typeof a.valor_fundo_reserva === "number" && a.valor_fundo_reserva > 0;
    const valorOrdinaria = temFCR ? Math.round((a.valor - (a.valor_fundo_reserva || 0)) * 100) / 100 : a.valor;
    linhas.push({
      fracao_nome: nomeFracao(a.id_fracao),
      proprietario_nome: nomeProprietario(a),
      numero_recibo: numero,
      tipo: a.tipo,
      parcela: "Quota Mensal",
      data_emissao: a.data,
      data_limite_pagamento: a.vencimento,
      valor: valorOrdinaria,
      estado: a.estado
    });
    if (temFCR) {
      linhas.push({
        fracao_nome: nomeFracao(a.id_fracao),
        proprietario_nome: nomeProprietario(a),
        numero_recibo: numero,
        tipo: a.tipo,
        parcela: "Fundo de Reserva",
        data_emissao: a.data,
        data_limite_pagamento: a.vencimento,
        valor: a.valor_fundo_reserva || 0,
        estado: a.estado
      });
    }
  });

  extras.forEach((a, idx) => {
    linhas.push({
      fracao_nome: nomeFracao(a.id_fracao),
      proprietario_nome: nomeProprietario(a),
      numero_recibo: `BR2-EXT ${String(idx + 1).padStart(5, "0")}`,
      tipo: a.tipo,
      parcela: "Quota Extraordinária",
      data_emissao: a.data,
      data_limite_pagamento: a.vencimento,
      valor: a.valor,
      estado: a.estado
    });
  });

  return linhas.sort((a, b) => a.fracao_nome.localeCompare(b.fracao_nome, "pt", { numeric: true }) || a.data_emissao.localeCompare(b.data_emissao));
}

export function generateSupplierPwaManualPDF(fornecedorNome: string, perfis: string[], passwordProvisoria?: string) {
  gerarPdfRegistoFornecedorHomologado({
    nome: fornecedorNome,
    perfis_pwa: perfis as any,
    pwa_password_provisoria: passwordProvisoria
  });
}

/**
 * Gera o PDF Oficial de Registo de Fornecedor Homologado & Credencial de Acesso
 */
export function gerarPdfRegistoFornecedorHomologado(
  fornecedor?: Partial<Fornecedor>,
  predio?: Predio,
  devolverDoc?: boolean
) {
  try {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    doc.setLanguage("pt");
    addPdfWatermark(doc);

    const condominioNome = "Condomínio Edifício Estrela da Barra";
    const fornecedorNome = fornecedor?.nome || "Fornecedor / Prestador de Serviços";
    const emailFornecedor = fornecedor?.email_contacto || fornecedor?.contacto || "fornecedor@empresa.pt";
    const nifPredio = predio?.nif || "900123456";
    const moradaFaturacao = predio?.morada_linha1 || "Rua Bento Rodrigues";
    const emailFaturacao = (predio as any)?.email_administracao || (predio as any)?.email || "administracao@condomanagerai.com";

    // Header Background
    doc.setFillColor(15, 23, 42); // Slate-900
    doc.rect(0, 0, 210, 42, "F");

    // Accent line
    doc.setFillColor(16, 185, 129); // Emerald-500
    doc.rect(0, 41, 210, 2, "F");

    // Title and Building Name
    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    doc.setTextColor(255, 255, 255);
    doc.text(condominioNome.toUpperCase(), 15, 17);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(148, 163, 184);
    doc.text("SISTEMA INTEGRADO DE GESTÃO DE CONDOMÍNIOS • CONDOMANAGER AI", 15, 25);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(52, 211, 153); // Emerald light
    doc.text("REGISTO DE FORNECEDOR HOMOLOGADO & CREDENCIAL DE ACESSO", 15, 33);

    let y = 50;

    // Greeting box
    doc.setFillColor(241, 245, 249);
    doc.roundedRect(15, y, 180, 24, 3, 3, "F");
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(15, y, 180, 24, 3, 3, "S");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(`Exmos. Senhores ${fornecedorNome},`, 20, y + 8);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `Confirmamos a conclusão do registo da vossa empresa no catálogo de fornecedores e prestadores homologados do ${condominioNome}.`,
      20,
      y + 16
    );

    y += 30;

    // SECTION 1: DADOS FISCAIS PARA FATURAÇÃO
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text("1. DADOS FISCAIS PARA FATURAÇÃO ELETRÓNICA", 15, y);
    doc.line(15, y + 2, 195, y + 2);

    y += 7;

    // Billing Box (Slate-50)
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(15, y, 180, 36, 3, 3, "F");
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(15, y, 180, 36, 3, 3, "S");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);

    doc.text(`• Designação: ${condominioNome}`, 20, y + 8);
    doc.text(`• NIF: ${nifPredio}`, 20, y + 15);
    doc.text(`• Morada de Faturação: ${moradaFaturacao}`, 20, y + 22);
    doc.text(`• E-mail para Envio de Faturas/Recibos: ${emailFaturacao}`, 20, y + 29);

    y += 42;

    // SECTION 2: DADOS DE ACESSO
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text("2. DADOS DE ACESSO À PLATAFORMA & PWA", 15, y);
    doc.line(15, y + 2, 195, y + 2);

    y += 7;

    // Credentials Box (Amber)
    doc.setFillColor(254, 243, 199);
    doc.roundedRect(15, y, 180, 36, 3, 3, "F");
    doc.setDrawColor(245, 158, 11);
    doc.roundedRect(15, y, 180, 36, 3, 3, "S");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(146, 64, 14);
    doc.text("CONSOLA DO FORNECEDOR / PWA: https://bentorodrigues2.condomanagerai.com", 20, y + 8);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text(`Utilizador (E-mail): ${emailFornecedor}`, 20, y + 16);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(180, 83, 9);
    doc.text(`Ativação do Acesso: verifique o seu email`, 20, y + 23);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(185, 28, 28);
    doc.text("⚠️ Enviámos um link seguro para o seu email para definir a sua própria palavra-passe de acesso.", 20, y + 30);

    y += 42;

    // SECTION 3: MÓDULOS E FUNCIONALIDADES PARA PARCEIROS
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text("3. MÓDULOS E FUNCIONALIDADES ATIVAS PARA O FORNECEDOR", 15, y);
    doc.line(15, y + 2, 195, y + 2);

    y += 6;

    const modulosFornecedor = [
      "• Submissão de Faturas e Recibos com Leitura Automática por Inteligência Artificial",
      "• Registo de Autos de Intervenção Técnica, Checklists Periódicas e Folhas de Limpeza",
      "• Consulta de Ordens de Trabalho e Adjudicações Aprovadas pela Administração",
      "• Notificação Imediata de Avarias e Chamados Urgentes no Edifício"
    ];

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);

    modulosFornecedor.forEach(item => {
      doc.text(item, 18, y);
      y += 6;
    });

    y += 4;

    // SECTION 4: COMO INSTALAR A PWA NO TELEMÓVEL
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text("4. COMO INSTALAR A APLICAÇÃO (PWA) NO SEU TELEMÓVEL", 15, y);
    doc.line(15, y + 2, 195, y + 2);

    y += 6;

    const passosPWA = [
      "• Aceda no seu telemóvel ao endereço: https://bentorodrigues2.condomanagerai.com",
      "• No iPhone (Safari): Toque no ícone de Partilha e selecione 'Adicionar ao Ecrã Principal'.",
      "• No Android (Chrome): Toque nos 3 pontos verticais e selecione 'Instalar Aplicação' ou 'Adicionar ao ecrã inicial'.",
      "• Tenha acesso imediato para fotografar intervenções, submeter faturas e consultar solicitações em tempo real."
    ];

    passosPWA.forEach(p => {
      const lines = doc.splitTextToSize(p, 175);
      doc.text(lines, 18, y);
      y += lines.length * 4.5 + 1.5;
    });

    // Sign-off
    y += 6;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(71, 85, 105);
    doc.text("Atentamente,", 18, y); y += 5;
    doc.setFont("helvetica", "bold");
    doc.setTextColor(15, 23, 42);
    doc.text("José Carlos Guerra", 18, y); y += 4.5;
    doc.setFont("helvetica", "normal");
    doc.text("+351 919 943 465", 18, y); y += 4.5;
    doc.setFont("helvetica", "bold");
    doc.setTextColor(16, 185, 129);
    doc.text("O Administrador do Condomínio", 18, y);

    // Footer
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(`Documento emitido para ${fornecedorNome} em ${new Date().toLocaleDateString("pt-PT")}. Confidencial.`, 105, 288, { align: "center" });

    if (devolverDoc) return doc;
    const blob = doc.output("blob");
    downloadBlob(blob, `Instrucoes_Acesso_Perfil_Fornecedor.pdf`);
  } catch (err) {
    console.error("Erro ao gerar PDF do Fornecedor:", err);
    if (typeof alert !== "undefined") alert("Ocorreu um erro ao gerar o PDF de Registo de Fornecedor Homologado.");
  }
}

export function generateCondominoPwaManualPDF(condominoNome: string, buildingName: string = "Condomínio Bento Rodrigues 2", _passwordProvisoria?: string, devolverDoc?: boolean) {
  try {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    doc.setLanguage("pt");
    let y = addPdfHeaderWithLogo(doc, `${buildingName} - Manual do Condómino`);

    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text(`GUIA OFICIAL DE UTILIZAÇÃO DO SITE & INSTALAÇÃO DA PWA`, 14, y);
    y += 6;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(71, 85, 105);
    doc.text(`Condómino(a): ${condominoNome}`, 14, y);
    y += 5;
    doc.text(`Edifício / Condomínio: ${buildingName}`, 14, y);
    y += 5;
    doc.text(`Data de Emissão: ${new Date().toLocaleDateString("pt-PT")}`, 14, y);
    y += 8;

    doc.setDrawColor(16, 185, 129);
    doc.setLineWidth(0.5);
    doc.line(14, y, 196, y);
    y += 7;

    // Credentials Box
    doc.setFillColor(240, 253, 244);
    doc.setDrawColor(187, 247, 208);
    doc.roundedRect(14, y, 182, 30, 3, 3, "FD");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(6, 95, 70);
    doc.text("ATIVAÇÃO DO SEU ACESSO À ÁREA RESERVADA DO CONDÓMINO", 18, y + 6);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`Link de Acesso Direto: https://bentorodrigues2.condomanagerai.com`, 18, y + 12);
    doc.text(`Verifique o seu email — enviámos um link seguro para definir a sua própria palavra-passe.`, 18, y + 17);
    doc.text(`Administração / Vizinho (3ºE): José Carlos Guerra`, 18, y + 22);
    doc.text(`Contacto Direto / Urgências: +351 919 943 465`, 18, y + 27);

    y += 36;

    const sections = [
      {
        title: "1. COMO INSTALAR A APLICAÇÃO (PWA) NO SEU TELEMÓVEL",
        items: [
          "• A aplicação funciona sem ocupar espaço na memória e não necessita de ir à App Store ou Google Play.",
          "• No iPhone (iOS / Safari): Abra https://bentorodrigues2.condomanagerai.com no Safari, toque no botão 'Partilhar' (ícone do quadrado com a seta para cima) e selecione 'Adicionar ao Ecrã Principal'.",
          "• No Android (Google Chrome): Abra https://bentorodrigues2.condomanagerai.com no Chrome, toque no menu dos 3 pontos no canto superior direito e selecione 'Instalar Aplicação' ou 'Adicionar ao ecrã inicial'.",
          "• Ficará com o ícone do condomínio no seu ecrã com abertura instantânea e notificações ativas."
        ]
      },
      {
        title: "2. ACOMPANHAMENTO DE SALDO & PAGAMENTOS COM CONCILIAÇÃO POR IA",
        items: [
          "• Consulte em tempo real o saldo da sua fração, histórico de quotas liquidadas e recibos oficiais.",
          "• Referência de Pagamento Personalizada: No seu perfil encontrará a sua referência única. Utilize-a sempre nas transferências bancárias para que a IA reconheça e credite o seu pagamento de imediato.",
          "• Envio de Comprovativos: Pode anexar o ficheiro PDF ou tirar foto ao comprovativo pelo telemóvel para validação automática."
        ]
      },
      {
        title: "3. COMUNICAÇÃO DIRETA & REPORTE DE AVARIAS NAS ÁREAS COMUNS",
        items: [
          "• Reporte avarias (elevador, iluminação, portão da garagem, limpezas) fotografando diretamente pela PWA.",
          "• Acompanhe em direto o estado de resolução das intervenções técnicas e os técnicos destacados.",
          "• Canal de mensagem direta com a administração do condomínio."
        ]
      },
      {
        title: "4. ARQUIVO DIGITAL, ATAS E ASSEMBLEIAS VIRTUAIS",
        items: [
          "• Consulte o Regulamento Interno do Edifício, atas aprovadas, apólices de seguro e orçamentos.",
          "• Participe em votações de assembleia através do telemóvel e descarregue os seus recibos de pagamento."
        ]
      }
    ];

    for (const sec of sections) {
      if (y > 245) {
        doc.addPage();
        addPdfWatermark(doc);
        y = 20;
      }

      doc.setFont("helvetica", "bold");
      doc.setFontSize(10);
      doc.setTextColor(4, 120, 87);
      doc.text(sec.title, 14, y);
      y += 5;

      doc.setFont("helvetica", "normal");
      doc.setFontSize(8.5);
      doc.setTextColor(15, 23, 42);

      for (const item of sec.items) {
        if (y > 265) {
          doc.addPage();
          addPdfWatermark(doc);
          y = 20;
        }
        const lines = doc.splitTextToSize(item, 180);
        doc.text(lines, 14, y);
        y += (lines.length * 4) + 2;
      }
      y += 3;
    }

    if (devolverDoc) return doc;
    const blob = doc.output("blob");
    downloadBlob(blob, `Instrucoes_Site_e_PWA_Condomino.pdf`);
  } catch (err) {
    console.error("Erro ao gerar Guia PWA Condómino PDF:", err);
  }
}

export interface ReceiptItem {
  movimentoNum: string;             // e.g. "MOV-2026-QM-BR2 00195"
  conceito: string;                 // e.g. "Quota Ordinária de Julho 2026"
  categoria: "Quota Mensal" | "Fundo Reserva" | "Quota Extra";
  valor: number;                    // e.g. 32.14
}

export interface ReceiptPdfData {
  tipoDocumento?: "RECIBO" | "NOTA_COBRANCA"; // Defaults to "RECIBO"
  reciboNum: string;             // e.g. "BR2 00195"
  dataPagamento?: string;        // e.g. "30-07-2026"
  dataEmissao?: string;          // e.g. "30-07-2026"
  dataLimite?: string;           // e.g. "08-08-2026"
  movimentoNum?: string;         // e.g. "MOV-2026-QM-BR2 00195"
  movimentoQuotaMensal?: string; // e.g. "MOV-2026-QM-BR2 00195"
  movimentoFundoReserva?: string;// e.g. "MOV-2026-FR-BR2 00195"
  movimentoQuotaExtra?: string;  // e.g. "MOV-2026-QE-BR2 00195"
  buildingName: string;          // e.g. "EDIFÍCIO ESTRELA DA BARRA"
  buildingAddress: string;       // e.g. "Rua Bento Rodrigues 2, Seixal"
  buildingNif: string;           // e.g. "900123456"
  buildingIban?: string;         // e.g. "PT50 0033 0000 12345678901 02"
  buildingEmail?: string;        // e.g. "condominio.estrela.barra@condomanager.ai"
  proprietarioNome: string;      // e.g. "Ana Silva"
  proprietarioNif?: string;      // e.g. "221230475"
  fracaoIdent: string;           // e.g. "Fração A (R/C Esq)"
  referenciaFracao?: string;     // e.g. "BR2-FRA" ou individual por fração para conciliação bancária por IA
  metodoPagamento?: string;      // e.g. "Transferência Bancária"
  quotaMensalVal?: number;       // e.g. 32.14
  fundoReservaVal?: number;      // e.g. 3.21
  quotaExtraVal?: number;        // e.g. 120.00
  isQuotaExtra?: boolean;        // default false
  descricaoQuota?: string;       // e.g. "Quota Ordinária de Julho 2026"
  items?: ReceiptItem[];         // Optional custom items array
  adminNome?: string;            // e.g. "Carlos Administrador - Administrador do Condomínio"
  adminSignatureBase64?: string; // Digital signature image
}

export function getPrazoLimiteTexto(dataEmissao?: string, dataLimite?: string): string {
  const meses = [
    "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
    "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
  ];
  
  if (dataLimite) {
    const parts = dataLimite.includes("-") ? dataLimite.split("-") : dataLimite.split("/");
    if (parts.length === 3) {
      let day = parseInt(parts[0], 10);
      let month = parseInt(parts[1], 10) - 1;
      let year = parseInt(parts[2], 10);
      if (parts[0].length === 4) {
        year = parseInt(parts[0], 10);
        month = parseInt(parts[1], 10) - 1;
        day = parseInt(parts[2], 10);
      }
      if (!isNaN(day) && !isNaN(month) && !isNaN(year) && month >= 0 && month < 12) {
        return `Liquidação até dia ${day.toString().padStart(2, "0")} de ${meses[month]} de ${year}`;
      }
    }
  }

  // If emitted on 25 of month X, limit is 08 of month X+1
  let baseDate = new Date();
  if (dataEmissao) {
    const parts = dataEmissao.includes("-") ? dataEmissao.split("-") : dataEmissao.split("/");
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        baseDate = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
      } else if (parts[2].length === 4) {
        baseDate = new Date(parseInt(parts[2], 10), parseInt(parts[1], 10) - 1, parseInt(parts[0], 10));
      }
    }
  }
  
  // Next month calculation: dia 08 of next month
  const nextMonthDate = new Date(baseDate.getFullYear(), baseDate.getMonth() + 1, 8);
  const nextMonthName = meses[nextMonthDate.getMonth()];
  const nextYear = nextMonthDate.getFullYear();

  return `Liquidação até dia 08 de ${nextMonthName} de ${nextYear}`;
}

export function generateReceiptPDF(data: ReceiptPdfData): jsPDF {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a5" });
  doc.setLanguage("pt");
  const isNotaCobranca = data.tipoDocumento === "NOTA_COBRANCA";

  // 1. Watermark Image
  try {
    if (WATERMARK_BASE64) {
      doc.saveGraphicsState?.();
      if ((doc as any).GState) {
        doc.setGState(new (doc as any).GState({ opacity: 0.08 }));
      }
      doc.addImage(WATERMARK_BASE64, "PNG", 60, 24, 90, 90);
      if ((doc as any).GState) {
        doc.setGState(new (doc as any).GState({ opacity: 1.0 }));
      }
      doc.restoreGraphicsState?.();
    }
  } catch (e) {
    console.warn("Watermark render issue:", e);
  }

  // Build Itemized List with Individual Movement Numbers
  const items: ReceiptItem[] = data.items ? [...data.items] : [];

  if (!data.items || data.items.length === 0) {
    const rawReciboSuffix = data.reciboNum || "BR2 00195";

    if (data.isQuotaExtra) {
      // Quota Extra Only
      const qeVal = data.quotaExtraVal ?? data.quotaMensalVal ?? 120.00;
      items.push({
        movimentoNum: data.movimentoQuotaExtra || data.movimentoNum || `MOV-2026-QE-${rawReciboSuffix}`,
        conceito: data.descricaoQuota || "Quota Extraordinária de Obras e Conservação",
        categoria: "Quota Extra",
        valor: qeVal
      });
    } else {
      // Quota Mensal Ordinária
      const qmVal = data.quotaMensalVal ?? 32.14;
      if (qmVal > 0) {
        items.push({
          movimentoNum: data.movimentoQuotaMensal || data.movimentoNum || `MOV-2026-QM-${rawReciboSuffix}`,
          conceito: data.descricaoQuota || "Quota Ordinária de Julho 2026",
          categoria: "Quota Mensal",
          valor: qmVal
        });
      }

      // Fundo Comum de Reserva (Does NOT apply to Extra Quotas)
      const frVal = data.fundoReservaVal ?? (qmVal > 0 ? Number((qmVal * 0.10).toFixed(2)) : 3.21);
      if (frVal > 0) {
        items.push({
          movimentoNum: data.movimentoFundoReserva || `MOV-2026-FR-${rawReciboSuffix}`,
          conceito: "Fundo Comum de Reserva (10% Legal)",
          categoria: "Fundo Reserva",
          valor: frVal
        });
      }

      // Quota Extra when additionally applicable
      if (data.quotaExtraVal && data.quotaExtraVal > 0) {
        items.push({
          movimentoNum: data.movimentoQuotaExtra || `MOV-2026-QE-${rawReciboSuffix}`,
          conceito: "Quota Extraordinária de Condomínio",
          categoria: "Quota Extra",
          valor: data.quotaExtraVal
        });
      }
    }
  }

  // 2. Top Header - Logo Horizontal (Exact 2.5:1 ratio, uncompressed and readable)
  try {
    if (LOGO_HORIZONTAL_BASE64) {
      // Original dimensions: 1983 x 793 (Ratio = 2.5 : 1)
      // 45mm width x 18mm height maintains exact proportions without squishing or stretching!
      doc.addImage(LOGO_HORIZONTAL_BASE64, "PNG", 12, 7, 45, 18);
    }
  } catch (e) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.setTextColor(15, 23, 42);
    doc.text("CONDOMANAGER AI", 12, 16);
  }

  // 3. Right Top Header Info Box (Recibo / Nota de Cobrança Nº, Data, Movimentos)
  doc.setFillColor(11, 20, 38);
  doc.rect(114, 7, 84, 18, "F");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(255, 255, 255);
  
  if (isNotaCobranca) {
    doc.text(`NOTA DE COBRANÇA Nº: ${data.reciboNum}`, 118, 11.5);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.5);
    doc.setTextColor(226, 232, 240);
    doc.text(`Data de Emissão: ${data.dataEmissao || data.dataPagamento || "30-07-2026"} • Limite: ${data.dataLimite || "08-08-2026"}`, 118, 15.5);
  } else {
    doc.text(`RECIBO DE PAGAMENTO Nº: ${data.reciboNum}`, 118, 11.5);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.5);
    doc.setTextColor(226, 232, 240);
    doc.text(`Data de Pagamento: ${data.dataPagamento || "30-07-2026"}`, 118, 15.5);
  }

  const movsListStr = items.map(i => i.movimentoNum).join(", ");
  const movsDisplay = movsListStr.length > 38 ? movsListStr.substring(0, 38) + "..." : movsListStr;
  doc.text(`Nºs Movimentos: ${movsDisplay}`, 118, 20);

  // 4. Two Identification Boxes (y=27 to 51)
  // Left Box: Condomínio
  doc.setFillColor(248, 250, 252);
  doc.rect(12, 27, 91, 24, "F");
  doc.setDrawColor(203, 213, 225);
  doc.rect(12, 27, 91, 24, "S");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(2, 132, 199); // Teal / Sky Blue header
  doc.text("CONDOMÍNIO DO EDIFÍCIO:", 15, 31.5);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  const bNameStr = (data.buildingName || "EDIFÍCIO ESTRELA DA BARRA").toUpperCase();
  doc.text(bNameStr.length > 38 ? bNameStr.substring(0, 38) + "..." : bNameStr, 15, 36);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Morada: ${data.buildingAddress || "Rua Bento Rodrigues 2, Seixal"}`, 15, 40.5);
  doc.text(`NIF: ${data.buildingNif || "900123456"} • Email: ${data.buildingEmail || "condominio.estrela.barra@condomanager.ai"}`, 15, 44.5);
  doc.setFont("helvetica", isNotaCobranca ? "bold" : "normal");
  if (isNotaCobranca) {
    doc.setTextColor(15, 23, 42);
  }
  doc.text(`IBAN: ${data.buildingIban || "PT50 0035 0123 4567 8901 2344 5"}`, 15, 48.5);

  // Right Box: Condómino / Proprietário & Fração
  doc.setFillColor(248, 250, 252);
  doc.rect(107, 27, 91, 24, "F");
  doc.setDrawColor(203, 213, 225);
  doc.rect(107, 27, 91, 24, "S");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(2, 132, 199); // Teal / Sky Blue header
  doc.text(isNotaCobranca ? "DESTINATÁRIO (CONDÓMINO / FRAÇÃO):" : "LIQUIDADO POR (PROPRIETÁRIO / FRAÇÃO):", 110, 31.5);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text(data.proprietarioNome || "Ana Silva", 110, 36);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`NIF: ${data.proprietarioNif || "221230475"} • Fração: ${data.fracaoIdent || "Fração A (R/C Esq)"}`, 110, 40.5);
  if (isNotaCobranca) {
    const refFracao = data.referenciaFracao || "BR2-FRA-A";
    doc.setFont("helvetica", "bold");
    doc.setTextColor(15, 23, 42);
    doc.text(`Ref. Individual da Fração (Cruzamento IA): ${refFracao}`, 110, 44.5);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(71, 85, 105);
    const prazoStr = getPrazoLimiteTexto(data.dataEmissao, data.dataLimite);
    doc.text(`Prazo Limite: ${prazoStr}`, 110, 48.5);
  } else {
    doc.text(`Fração: ${data.fracaoIdent || "Fração A (R/C Esq)"}`, 110, 44.5);
    doc.text(`Método de Pagamento: ${data.metodoPagamento || "Transferência Bancária"}`, 110, 48.5);
  }

  // 5. Itemized Table of Values (Discriminated by Row and Movement Number)
  // Table Header (y = 53)
  doc.setFillColor(11, 20, 38);
  doc.rect(12, 53, 186, 6, "F");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(255, 255, 255);
  doc.text("Nº MOVIMENTO", 15, 57);
  doc.text("DESCRITIVO DO CONCEITO / QUOTA", 55, 57);
  doc.text("CATEGORIA", 138, 57);
  doc.text("VALOR (€)", 194, 57, { align: "right" });

  let currentY = 59;
  let totalRecibo = 0;

  items.forEach((item, idx) => {
    totalRecibo += item.valor;

    doc.setFillColor(idx % 2 === 0 ? 255 : 248, idx % 2 === 0 ? 255 : 250, idx % 2 === 0 ? 255 : 252);
    doc.rect(12, currentY, 186, 6.5, "F");
    doc.setDrawColor(226, 232, 240);
    doc.rect(12, currentY, 186, 6.5, "S");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.8);
    doc.setTextColor(30, 41, 59);
    doc.text(item.movimentoNum, 15, currentY + 4.2);

    doc.setFont("helvetica", "normal");
    doc.text(item.conceito, 55, currentY + 4.2);

    doc.setFont("helvetica", "bold");
    if (item.categoria === "Fundo Reserva") {
      doc.setTextColor(194, 65, 12); // Orange / Amber #c2410c
    } else if (item.categoria === "Quota Extra") {
      doc.setTextColor(190, 24, 93); // Rose / Magenta
    } else {
      doc.setTextColor(13, 148, 136); // Teal #0d9488
    }
    doc.text(item.categoria.toUpperCase(), 138, currentY + 4.2);

    doc.setFont("helvetica", "bold");
    doc.setTextColor(15, 23, 42);
    doc.text(`${item.valor.toFixed(2)} €`, 194, currentY + 4.2, { align: "right" });

    currentY += 6.5;
  });

  // Total Banner (below items table)
  doc.setFillColor(248, 250, 252);
  doc.rect(12, currentY + 1, 186, 7.5, "F");
  doc.setDrawColor(203, 213, 225);
  doc.rect(12, currentY + 1, 186, 7.5, "S");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(6.8);
  doc.setTextColor(71, 85, 105);
  doc.text("Isento de I.V.A. nos termos do artº 9º do nº21 do CIVA", 15, currentY + 5.8);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(13, 148, 136);
  const totalLabel = isNotaCobranca ? "TOTAL A PAGAR:" : "TOTAL DO RECIBO:";
  doc.text(`${totalLabel} ${totalRecibo.toFixed(2)} €`, 194, currentY + 5.8, { align: "right" });

  currentY += 10.5;

  if (isNotaCobranca) {
    // Payment Instructions Box for Nota de Cobrança (Bank Transfer + IA Fraction Ref)
    const refFracao = data.referenciaFracao || "BR2-FRA";
    doc.setFillColor(248, 250, 252);
    doc.rect(12, currentY, 186, 11.5, "F");
    doc.setDrawColor(203, 213, 225);
    doc.rect(12, currentY, 186, 11.5, "S");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`DADOS PARA PAGAMENTO (TRANSFERÊNCIA BANCÁRIA): IBAN: ${data.buildingIban || "PT50 0035 0123 4567 8901 2344 5"} • Montante: ${totalRecibo.toFixed(2)} €`, 15, currentY + 4);

    doc.setFont("helvetica", "bold");
    doc.setTextColor(2, 132, 199);
    doc.text(`Descritivo Obrigatório na Transferência: ${refFracao} (Referência individual da fração para cruzamento de dados IA)`, 15, currentY + 8);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(5.8);
    doc.setTextColor(71, 85, 105);
    doc.text(`Envio de Comprovativos: Envie para ${data.buildingEmail || "administracao@condomanagerai.com"} ou submeta diretamente através da aplicação.`, 15, currentY + 11.2);

    currentY += 14;
  } else {
    // Quittance Statement for Recibo de Pagamento
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.5);
    doc.setTextColor(100, 116, 139);
    doc.text("O presente documento serve de comprovativo oficial de pagamento para todos os efeitos legais, comprovando a liquidação dos valores discriminados.", 12, currentY + 2);

    currentY += 3;
  }

  // Admin Digital Signature Box
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.5);
  doc.setTextColor(15, 23, 42);
  doc.text("A ADMINISTRAÇÃO DO CONDOMÍNIO", 130, currentY + 6);

  // Assinatura digital do gestor ou em caso de ausência colocar o nome do administrador
  const adminSig = data.adminSignatureBase64 || 
                   localStorage.getItem("admin_signature_digital") || 
                   localStorage.getItem("assinatura_admin_base64") || 
                   localStorage.getItem("admin_digital_signature");

  const adminNameDisplay = data.adminNome || 
                           localStorage.getItem("admin_nome_gestor") || 
                           "José Carlos Guerra (Administrador do Condomínio)";

  if (adminSig && adminSig.startsWith("data:image")) {
    try {
      doc.addImage(adminSig, "PNG", 130, currentY + 7, 50, 12);
      // Rótulo discreto com nome do titular da assinatura digital
      doc.setFont("helvetica", "normal");
      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);
      doc.text(`Assinado Digitalmente: ${adminNameDisplay}`, 130, currentY + 20.5);
    } catch (e) {
      console.warn("Could not render digital signature image, using text name fallback:", e);
      doc.setDrawColor(203, 213, 225);
      doc.line(130, currentY + 16, 192, currentY + 16);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.2);
      doc.setTextColor(30, 41, 59);
      doc.text(adminNameDisplay, 130, currentY + 20.5);
    }
  } else {
    // Em caso de ausência de assinatura digital: traço formal e nome do administrador
    doc.setDrawColor(203, 213, 225);
    doc.line(130, currentY + 16, 192, currentY + 16);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.2);
    doc.setTextColor(30, 41, 59);
    doc.text(adminNameDisplay, 130, currentY + 20.5);
  }

  doc.setFontSize(6);
  doc.setTextColor(148, 163, 184);
  doc.text(`Documento nº ${data.reciboNum} • Autenticidade e Pagamento Digitalmente Garantidos`, 12, currentY + 21);

  return doc;
}

export function downloadReceiptPDF(data: ReceiptPdfData, customFilename?: string) {
  try {
    const doc = generateReceiptPDF({ ...data, tipoDocumento: data.tipoDocumento || "RECIBO" });
    const filename = customFilename || `Recibo_de_Pagamento_${data.reciboNum.replace(/\s+/g, '_')}.pdf`;
    doc.save(filename);
  } catch (err) {
    console.error("Erro ao gerar recibo PDF A5:", err);
  }
}

export function downloadNotaCobrancaPDF(data: ReceiptPdfData, customFilename?: string) {
  try {
    const doc = generateReceiptPDF({ ...data, tipoDocumento: "NOTA_COBRANCA" });
    const filename = customFilename || `Nota_de_Cobranca_Mensal_${data.reciboNum.replace(/\s+/g, '_')}.pdf`;
    doc.save(filename);
  } catch (err) {
    console.error("Erro ao gerar nota de cobrança PDF A5:", err);
  }
}

export function gerarPdfEtiquetasChaves(
  nomePredio: string,
  chaves: any[],
  opcoesChaveiro?: {
    numChaveiro?: string;
    codigoConjunto?: string;
    identificacaoConjunto?: string;
  }
) {
  try {
    const doc = new jsPDF({ orientation: "p", unit: "mm", format: "a4" });
    doc.setLanguage("pt");
    
    const labelWidth = 30; // 3cm
    const labelHeight = 15; // 1.5cm
    const marginX = 10;
    const marginY = 15;
    const gapX = 2;
    const gapY = 2;
    
    const cols = 6;
    const rowsPerPage = 16;
    
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text(`ETIQUETAS DE CHAVEIRO - ${(nomePredio || "CONDOMÍNIO").toUpperCase()}`, marginX, 10);
    doc.setFontSize(7);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(100, 116, 139);
    doc.text(`Dimensões: 3,0 cm x 1,5 cm (30x15 mm) • Recorte pelas linhas tracejadas`, marginX + 105, 10);

    const numChaveiroAtribuido = opcoesChaveiro?.numChaveiro || chaves.find(c => c.num_chaveiro && c.num_chaveiro.trim().length > 0)?.num_chaveiro || "Chaveiro #1";
    
    // Extract base prefix from building name or key codes (e.g. BR2PP)
    const firstKeyWithCode = chaves.find(c => c.codigo_chave && c.codigo_chave.includes(" "));
    const prefixoIniciais = firstKeyWithCode ? firstKeyWithCode.codigo_chave.split(" ")[0] : "CHV";
    const masterCode = opcoesChaveiro?.codigoConjunto || `${prefixoIniciais}-CHV-${numChaveiroAtribuido.replace(/[^0-9]/g, "") || "01"}`;
    const setIdent = opcoesChaveiro?.identificacaoConjunto || "Conjunto Geral do Chaveiro Principal";

    // Summary of key areas contained in keychain
    const keyNamesList = chaves.map(c => c.area_nome || "Chave").join(", ");
    const keyNamesShort = keyNamesList.length > 32 ? keyNamesList.substring(0, 30) + "…" : keyNamesList;

    // Prepare items list: 1st item is the Green CondoManager AI Master Keychain Tag, followed by individual key tags
    const itemsToPrint = [
      { 
        isGreenKeychainTag: true, 
        num_chaveiro: numChaveiroAtribuido,
        codigo_conjunto: masterCode,
        identificacao_conjunto: setIdent,
        resumo_chaves: keyNamesShort
      },
      ...chaves.map(c => ({ isGreenKeychainTag: false, ...c }))
    ];

    let col = 0;
    let row = 0;
    
    itemsToPrint.forEach((item, index) => {
      if (index > 0 && index % (cols * rowsPerPage) === 0) {
        doc.addPage();
        col = 0;
        row = 0;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(10);
        doc.setTextColor(15, 23, 42);
        doc.text(`ETIQUETAS DE CHAVEIRO - ${(nomePredio || "CONDOMÍNIO").toUpperCase()} (Pág. ${doc.getNumberOfPages()})`, marginX, 10);
      }
      
      const x = marginX + col * (labelWidth + gapX);
      const y = marginY + row * (labelHeight + gapY);

      const bNameShort = (nomePredio || "Condomínio").length > 18 ? (nomePredio || "Condomínio").substring(0, 18) + "…" : (nomePredio || "Condomínio");

      if (item.isGreenKeychainTag) {
        // --- 1. ETIQUETA VERDE CONDOMANAGER AI (CHAVEIRO PRINCIPAL) ---
        doc.setDrawColor(4, 120, 87);
        doc.setLineWidth(0.2);
        try {
          (doc as any).setLineDashPattern([1, 1], 0);
        } catch (e) {}
        doc.rect(x, y, labelWidth, labelHeight);
        
        try {
          (doc as any).setLineDashPattern([], 0);
        } catch (e) {}

        // Solid CondoManager AI Green Background
        doc.setFillColor(5, 150, 105); // Emerald-600
        doc.rect(x + 0.2, y + 0.2, labelWidth - 0.4, labelHeight - 0.4, "F");

        // Watermark image adapted to space (/public/marca/19-marca-dagua-logo-cinza-claro.png)
        const wmTag = (typeof window !== "undefined" && (window as any).__WATERMARK_B64) || WATERMARK_BASE64;
        if (wmTag && wmTag.length > 50) {
          try {
            doc.saveGraphicsState?.();
            if ((doc as any).GState) {
              doc.setGState(new (doc as any).GState({ opacity: 0.25 }));
            }
            doc.addImage(wmTag, "PNG", x + 5, y + 1.5, 20, 12);
            if ((doc as any).GState) {
              doc.setGState(new (doc as any).GState({ opacity: 1.0 }));
            }
            doc.restoreGraphicsState?.();
          } catch (e) {
            console.warn("Watermark error on green tag:", e);
          }
        }

        // White Key Ring circle indicator
        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(209, 250, 229);
        doc.circle(x + 3.2, y + labelHeight / 2, 0.9, "FD");

        // Brand & Building Header
        doc.setFont("helvetica", "bold");
        doc.setFontSize(4.2);
        doc.setTextColor(236, 253, 245);
        doc.text(`CONDOMANAGER AI • ${bNameShort.toUpperCase()}`, x + 5, y + 3.0);

        // Assigned Keychain Number & Master Code
        doc.setFont("helvetica", "bold");
        doc.setFontSize(5.5);
        doc.setTextColor(255, 255, 255);
        doc.text(`CHAVEIRO Nº ${item.num_chaveiro}`, x + 5, y + 5.8);

        // Master Set Code (CÓDIGO DO CONJUNTO)
        doc.setFont("courier", "bold");
        doc.setFontSize(5.5);
        doc.setTextColor(254, 240, 138); // Yellow-200 for code pop
        doc.text(`CÓD: ${item.codigo_conjunto}`, x + 5, y + 8.8);

        // Identification & Key Summary
        doc.setFont("helvetica", "bold");
        doc.setFontSize(4.2);
        doc.setTextColor(236, 253, 245);
        const setIdentShort = (item.identificacao_conjunto || "Conjunto Geral").length > 22 ? (item.identificacao_conjunto || "Conjunto Geral").substring(0, 20) + "…" : (item.identificacao_conjunto || "Conjunto Geral");
        doc.text(`${setIdentShort} (${chaves.length} Chvs)`, x + 5, y + 11.4);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(3.8);
        doc.setTextColor(209, 250, 229);
        doc.text(item.resumo_chaves || "Chaves de acesso comum", x + 5, y + 13.8);

      } else {
        // --- 2. ETIQUETA INDIVIDUAL DE CHAVE COM MARCA DE ÁGUA ---
        // Outer dotted line
        doc.setDrawColor(148, 163, 184);
        doc.setLineWidth(0.2);
        try {
          (doc as any).setLineDashPattern([1, 1], 0);
        } catch (e) {}
        doc.rect(x, y, labelWidth, labelHeight);
        
        try {
          (doc as any).setLineDashPattern([], 0);
        } catch (e) {}
        
        // Accent bar
        if (item.no_claviculario) {
          doc.setFillColor(16, 185, 129);
        } else {
          doc.setFillColor(100, 116, 139);
        }
        doc.rect(x + 0.3, y + 0.3, 1.5, labelHeight - 0.6, "F");
        
        // Keyhole ring circle indicator
        doc.setFillColor(241, 245, 249);
        doc.setDrawColor(203, 213, 225);
        doc.circle(x + 3.2, y + labelHeight / 2, 0.9, "FD");

        // Watermark image adapted to space (/public/marca/19-marca-dagua-logo-cinza-claro.png)
        const wmIndividual = (typeof window !== "undefined" && (window as any).__WATERMARK_B64) || WATERMARK_BASE64;
        if (wmIndividual && wmIndividual.length > 50) {
          try {
            doc.saveGraphicsState?.();
            if ((doc as any).GState) {
              doc.setGState(new (doc as any).GState({ opacity: 0.12 }));
            }
            doc.addImage(wmIndividual, "PNG", x + 5, y + 1.5, 20, 12);
            if ((doc as any).GState) {
              doc.setGState(new (doc as any).GState({ opacity: 1.0 }));
            }
            doc.restoreGraphicsState?.();
          } catch (e) {
            console.warn("Watermark error on key tag:", e);
          }
        }
        
        // Building name
        doc.setFont("helvetica", "bold");
        doc.setFontSize(5);
        doc.setTextColor(71, 85, 105);
        doc.text(bNameShort.toUpperCase(), x + 5, y + 3.2);
        
        // Key Name
        doc.setFont("helvetica", "bold");
        doc.setFontSize(6.5);
        doc.setTextColor(15, 23, 42);
        const keyNameShort = (item.area_nome || "Chave").length > 17 ? (item.area_nome || "Chave").substring(0, 16) + "…" : (item.area_nome || "Chave");
        doc.text(keyNameShort, x + 5, y + 6.8);
        
        // Key Code
        doc.setFont("courier", "bold");
        doc.setFontSize(6);
        doc.setTextColor(30, 58, 138);
        doc.text(item.codigo_chave || `CHV-${index}`, x + 5, y + 10.2);
        
        // Quantity and Chaveiro Num
        doc.setFont("helvetica", "bold");
        doc.setFontSize(5);
        doc.setTextColor(16, 185, 129);
        const chaveiroTxt = item.num_chaveiro ? ` • Chav. ${item.num_chaveiro}` : ` • Chav. ${numChaveiroAtribuido}`;
        doc.text(`Qtd: ${item.quantidade || 1} un${chaveiroTxt}`, x + 5, y + 13.5);
      }

      col++;
      if (col >= cols) {
        col = 0;
        row++;
      }
    });
    
    doc.save(`Etiquetas_Chaves_3x1.5cm_${(nomePredio || "Condominio").replace(/\s+/g, "_")}.pdf`);
  } catch (err) {
    console.error("Erro ao gerar PDF de Etiquetas de Chaves:", err);
    alert("Ocorreu um erro ao gerar o PDF de etiquetas de chaves.");
  }
}

/**
 * Gera o PDF Oficial de Boas-Vindas, Atribuição de Perfil e Credenciais Provisórias para o Administrador do Condomínio
 */
export function gerarPdfBoasVindasAdministrador(
  adminInfo?: Partial<GestorCarteira>,
  predios?: Predio[],
  condominioNome: string = "Condomínio Edifício Estrela da Barra",
  devolverDoc?: boolean,
  logoUrl?: string
) {
  try {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    doc.setLanguage("pt");
    addPdfWatermark(doc);

    const nomeAdmin = adminInfo?.nome || "Administrador do Condomínio";
    const emailAdmin = adminInfo?.email || "administracao@condomanagerai.com";
    const tlmAdmin = adminInfo?.tlm || "+351 919 943 465";

    // Header Background
    doc.setFillColor(15, 23, 42); // Slate-900
    doc.rect(0, 0, 210, 42, "F");

    // Accent line
    doc.setFillColor(16, 185, 129); // Emerald-500
    doc.rect(0, 41, 210, 2, "F");

    // Logótipo White-Label da empresa gestora (quando definido), canto superior direito
    if (logoUrl) {
      try {
        const formato = logoUrl.includes("image/png") ? "PNG" : logoUrl.includes("image/jpeg") ? "JPEG" : "WEBP";
        doc.addImage(logoUrl, formato, 170, 6, 25, 25);
      } catch (eLogo) {
        console.warn("[gerarPdfBoasVindasAdministrador] Falha ao desenhar logótipo white-label:", eLogo);
      }
    }

    // Title and Building Name
    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    doc.setTextColor(255, 255, 255);
    doc.text(condominioNome.toUpperCase(), 15, 17);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(148, 163, 184);
    doc.text("SISTEMA INTEGRADO DE GESTÃO DE CONDOMÍNIOS • CONDOMANAGER AI", 15, 25);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(52, 211, 153); // Emerald light
    doc.text("NOMEAÇÃO & ATIVAÇÃO DE ACESSO À GESTÃO • PERFIL ADMINISTRADOR", 15, 33);

    let y = 50;

    // Greeting box
    doc.setFillColor(241, 245, 249);
    doc.roundedRect(15, y, 180, 24, 3, 3, "F");
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(15, y, 180, 24, 3, 3, "S");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(`Exmo.(a) Sr.(a) Administrador do Condomínio,`, 20, y + 8);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `Confirmamos a sua integração com sucesso no sistema de gestão do ${condominioNome}.`,
      20,
      y + 16
    );

    y += 30;

    // SECTION 1: PERFIL & DADOS DE ACESSO
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text("1. IDENTIFICAÇÃO & DADOS DE ACESSO", 15, y);
    doc.line(15, y + 2, 195, y + 2);

    y += 7;

    // Credentials Box (Amber)
    doc.setFillColor(254, 243, 199); // Amber-100
    doc.roundedRect(15, y, 180, 36, 3, 3, "F");
    doc.setDrawColor(245, 158, 11);
    doc.roundedRect(15, y, 180, 36, 3, 3, "S");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(146, 64, 14); // Amber-900
    doc.text("CONSOLA DE ADMINISTRAÇÃO: https://bentorodrigues2.condomanagerai.com", 20, y + 8);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text(`Utilizador (E-mail): ${emailAdmin}`, 20, y + 16);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(180, 83, 9);
    doc.text(`Ativação do Acesso: verifique o seu email`, 20, y + 23);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(185, 28, 28);
    doc.text("⚠️ Enviámos um link seguro para o seu email para definir a sua própria palavra-passe de acesso.", 20, y + 30);

    y += 42;

    // SECTION 2: PRIVILÉGIOS E MÓDULOS ATIVADOS
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text("2. PRIVILÉGIOS E MÓDULOS ATIVADOS (SUPER ADMIN)", 15, y);
    doc.line(15, y + 2, 195, y + 2);

    y += 6;

    const modulosAdmin = [
      "• Perfil de Acesso: Administrador do Condomínio (Super Admin / Acesso Total)",
      "• Gestão de Tesouraria e Extratos Bancários com Reconciliação IA em Tempo Real",
      "• Emissão de Notas de Cobrança e Linhas Multibanco / Referências Automáticas",
      "• Gestão de Sinistros, Seguros e Livro de Vistorias Técnicas das Infraestruturas",
      "• Assembleia Virtual com Votação em Tempo Real, Controlo de Quórum e Minutas de Atas",
      "• Controlo Cadastral & Jurídico: Registo de frações, autos de vistoria e contencioso/cobrança coerciva",
      "• Parametrização do Autoresponder IA e Regras de Triagem Automática do Edifício"
    ];

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);

    modulosAdmin.forEach(item => {
      doc.text(item, 18, y);
      y += 6;
    });

    y += 4;

    // SECTION 3: INSTRUÇÕES PARA APLICAÇÃO NO TELEMÓVEL (PWA)
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text("3. COMO INSTALAR A APLICAÇÃO (PWA) NO SEU TELEMÓVEL", 15, y);
    doc.line(15, y + 2, 195, y + 2);

    y += 6;

    const passosPWA = [
      "• Aceda no seu telemóvel ao endereço: https://bentorodrigues2.condomanagerai.com",
      "• No iPhone (Safari): Toque no ícone de Partilha (quadrado com seta para cima) e escolha 'Adicionar ao Ecrã Principal'.",
      "• No Android (Google Chrome): Toque nos 3 pontos no topo direito e selecione 'Instalar Aplicação' ou 'Adicionar ao ecrã inicial'.",
      "• Aceda a qualquer momento às finanças, aprovações, notificações urgentes e chat com condóminos diretamente pelo telemóvel."
    ];

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);

    passosPWA.forEach(p => {
      const lines = doc.splitTextToSize(p, 175);
      doc.text(lines, 18, y);
      y += lines.length * 4.5 + 1.5;
    });

    // Sign-off
    y += 6;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text("Cordiais saudações,", 18, y); y += 5;
    doc.setFont("helvetica", "bold");
    doc.setTextColor(15, 23, 42);
    doc.text("CondoManager AI - Central de Operações", 18, y);

    // Footer
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(`Documento emitido para ${nomeAdmin} em ${new Date().toLocaleDateString("pt-PT")}. Confidencial.`, 105, 288, { align: "center" });

    if (devolverDoc) return doc;
    const blob = doc.output("blob");
    downloadBlob(blob, `Instrucoes_Acesso_Perfil_Administrador.pdf`);
  } catch (err) {
    console.error("Erro ao gerar PDF do Administrador:", err);
    if (typeof alert !== "undefined") alert("Ocorreu um erro ao gerar o PDF de Boas-Vindas do Administrador.");
  }
}

/**
 * Gera o PDF Oficial de Boas-Vindas, Atribuição de Perfil e Credenciais Provisórias para Gestores da Empresa
 */
export function gerarPdfBoasVindasGestor(
  gestor?: Partial<GestorCarteira>,
  predios?: Predio[],
  empresaNome: string = "Condomínio Edifício Estrela da Barra",
  logoUrl?: string,
  devolverDoc?: boolean
) {
  if (gestor?.perfil === "ADMIN") {
    return gerarPdfBoasVindasAdministrador(gestor, predios, empresaNome, devolverDoc, logoUrl);
  }

  try {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    doc.setLanguage("pt");
    addPdfWatermark(doc);

    const nomeGestor = gestor?.nome || "Gestor de Carteira";
    const emailGestor = gestor?.email || "gestor@condomanagerai.com";
    const tlmGestor = gestor?.tlm || "+351 919 943 465";

    // Header Background
    doc.setFillColor(15, 23, 42); // Slate-900
    doc.rect(0, 0, 210, 42, "F");

    // Accent line
    doc.setFillColor(16, 185, 129); // Emerald-500
    doc.rect(0, 41, 210, 2, "F");

    // Logótipo White-Label da empresa gestora (quando definido), canto superior direito
    if (logoUrl) {
      try {
        const formato = logoUrl.includes("image/png") ? "PNG" : logoUrl.includes("image/jpeg") ? "JPEG" : "WEBP";
        doc.addImage(logoUrl, formato, 170, 6, 25, 25);
      } catch (eLogo) {
        console.warn("[gerarPdfBoasVindasGestor] Falha ao desenhar logótipo white-label:", eLogo);
      }
    }

    // Title and Company/Building Name
    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    doc.setTextColor(255, 255, 255);
    doc.text(empresaNome.toUpperCase(), 15, 17);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(148, 163, 184);
    doc.text("SISTEMA INTEGRADO DE GESTÃO DE CONDOMÍNIOS • CONDOMANAGER AI", 15, 25);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(52, 211, 153); // Emerald light
    doc.text("NOMEAÇÃO & ATIVAÇÃO DE ACESSO À GESTÃO • PERFIL GESTOR", 15, 33);

    let y = 50;

    // Greeting box
    doc.setFillColor(241, 245, 249);
    doc.roundedRect(15, y, 180, 24, 3, 3, "F");
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(15, y, 180, 24, 3, 3, "S");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(`Exmo.(a) Sr.(a) Gestor(a) de Portfólio / Operacional,`, 20, y + 8);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `Confirmamos a sua integração com sucesso no sistema de gestão do ${empresaNome}.`,
      20,
      y + 16
    );

    y += 30;

    // SECTION 1: PERFIL & DADOS DE ACESSO
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text("1. IDENTIFICAÇÃO DO GESTOR & CREDENCIAIS DE ACESSO", 15, y);
    doc.line(15, y + 2, 195, y + 2);

    y += 7;

    // Credentials Box (Amber)
    doc.setFillColor(254, 243, 199);
    doc.roundedRect(15, y, 180, 36, 3, 3, "F");
    doc.setDrawColor(245, 158, 11);
    doc.roundedRect(15, y, 180, 36, 3, 3, "S");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(146, 64, 14);
    doc.text("CONSOLA DE ADMINISTRAÇÃO: https://bentorodrigues2.condomanagerai.com", 20, y + 8);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text(`Utilizador (E-mail): ${emailGestor}`, 20, y + 16);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(180, 83, 9);
    doc.text(`Ativação do Acesso: verifique o seu email`, 20, y + 23);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(185, 28, 28);
    doc.text("⚠️ Enviámos um link seguro para o seu email para definir a sua própria palavra-passe de acesso.", 20, y + 30);

    y += 42;

    // SECTION 2: PRIVILÉGIOS E MÓDULOS ATIVADOS (GESTOR)
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text("2. PRIVILÉGIOS E MÓDULOS ATIVADOS (GESTOR OPERACIONAL)", 15, y);
    doc.line(15, y + 2, 195, y + 2);

    y += 6;

    const modulosGestor = [
      "• Perfil de Acesso: Gestor de Portfólio / Gestor Operacional",
      "• Gestão Operacional de Ocorrências e Triagem de Avarias nas Áreas Comuns",
      "• Supervisão de Limpezas, Equipamentos Técnicos e Vistorias Periódicas",
      "• Acompanhamento de Fornecedores, Obras em Curso e Contratos de Manutenção",
      "• Comunicação Direta com Condóminos, Emissão de Comunicados e Notificações",
      "• Consulta Documental do Edifício, Atas e Gestão de Reservas de Espaços Comuns"
    ];

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);

    modulosGestor.forEach(item => {
      doc.text(item, 18, y);
      y += 6;
    });

    y += 4;

    // SECTION 3: INSTRUÇÕES PARA APLICAÇÃO NO TELEMÓVEL (PWA)
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text("3. COMO INSTALAR A APLICAÇÃO (PWA) NO SEU TELEMÓVEL", 15, y);
    doc.line(15, y + 2, 195, y + 2);

    y += 6;

    const passosPWA = [
      "• Aceda no seu telemóvel ao endereço: https://bentorodrigues2.condomanagerai.com",
      "• No iPhone (Safari): Toque no ícone de Partilha (quadrado com seta para cima) e escolha 'Adicionar ao Ecrã Principal'.",
      "• No Android (Google Chrome): Toque nos 3 pontos no topo direito e selecione 'Instalar Aplicação' ou 'Adicionar ao ecrã inicial'.",
      "• Aceda a qualquer momento à triagem de ocorrências, aprovação de despesas e resposta a solicitações pelo telemóvel."
    ];

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);

    passosPWA.forEach(p => {
      const lines = doc.splitTextToSize(p, 175);
      doc.text(lines, 18, y);
      y += lines.length * 4.5 + 1.5;
    });

    // Sign-off
    y += 6;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text("Cordiais saudações,", 18, y); y += 5;
    doc.setFont("helvetica", "bold");
    doc.setTextColor(15, 23, 42);
    doc.text("CondoManager AI - Central de Operações", 18, y);

    // Footer
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(`Documento emitido para ${nomeGestor} em ${new Date().toLocaleDateString("pt-PT")}. Confidencial.`, 105, 288, { align: "center" });

    if (devolverDoc) return doc;
    const blob = doc.output("blob");
    downloadBlob(blob, `Instrucoes_Acesso_Perfil_Gestor.pdf`);
  } catch (err) {
    console.error("Erro ao gerar PDF de Boas-Vindas do Gestor:", err);
    if (typeof alert !== "undefined") alert("Ocorreu um erro ao gerar o PDF de Boas-Vindas do Gestor.");
  }
}

// ============================================================================
// EXPORTAÇÃO GLOBAL DO BALANCETE / MAPA ANUAL DE 12 QUOTAS MENSAIS (EXCEL / CSV)
// ============================================================================
export async function exportarBalanceteMapaAnualXLS(
  predio: Predio,
  fracoes: Fracao[],
  ano: number | string = 2026,
  avisos: any[] = [],
  movimentos: any[] = []
) {
  try {
    const meses = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
    const anoNum = Number(ano);
    const predioFracoes = fracoes.filter(f => f.id_predio === predio.id_predio || !f.id_predio || fracoes.length <= 10);

    // Antes esta função inventava os 12 meses (pago/pendente a partir de
    // "permilagem % 3") e todo o balancete sintético (despesas fixas
    // fictícias) — um documento com números que não existiam. Passa a usar
    // sempre os avisos e movimentos reais recebidos; sem esses dados mostra
    // "—"/"Sem dados", nunca um valor inventado.
    //
    // "data" no aviso é a data de EMISSÃO da nota, não o mês da quota —
    // avisos retroativos (emissão em atraso de vários meses) são todos
    // emitidos no mesmo dia. O mês real está sempre em "vencimento".
    const mesReferenciaAviso = (a: any): Date => new Date(a.vencimento || a.data);
    // "administração anterior" aparece em dois contextos: dívidas avulsas
    // por pagar (excluir da grelha mensal, não são de 1 só mês) e os
    // lançamentos históricos de jan-maio já "liquidados junto da
    // administração anterior" (mostrar como qualquer outro mês pago) —
    // exclui só quando o próprio aviso ainda está Pendente. Usar o campo
    // "estado" em vez de procurar a palavra "liquidad" na descrição: uma
    // dívida de arranque Pendente cuja nota refere que OUTROS meses já
    // foram liquidados (ex: "4 meses já liquidados... restam agosto e
    // setembro") continha a palavra "liquidad" e escapava à exclusão,
    // ficando a colidir com o mês do seu vencimento mesmo sem estar paga.
    const ehDividaAnteriorAvulsa = (a: any): boolean =>
      /administra[cç][aã]o anterior/i.test(a.descricao || "") && a.estado !== "Pago";

    const avisosOrdinariosAno = avisos.filter(a => {
      if (!a?.data && !a?.vencimento) return false;
      const d = mesReferenciaAviso(a);
      return !isNaN(d.getTime()) && d.getFullYear() === anoNum && String(a.tipo || "").includes("Ordinária");
    });

    const headers = [
      "Fração",
      "Piso",
      "Proprietário",
      "NIF",
      "Email",
      "Permilagem (‰)",
      ...meses.map(m => `${m}/${ano}`),
      "Total Emitido (€)",
      "Total Liquidado (€)",
      "Dívida de Anos Anteriores (€)",
      "Saldo Pendente / Dívida (€)",
      "Situação"
    ];

    let sumPermilagem = 0;
    let sumTotalEmitido = 0;
    let sumTotalLiquidado = 0;
    let sumDividaAnterior = 0;
    let sumSaldoPendente = 0;
    const sumMeses: number[] = new Array(12).fill(0);

    const rows: string[][] = predioFracoes.map((f) => {
      const perm = f.permilagem || 0;
      sumPermilagem += perm;

      const avisosFracao = avisosOrdinariosAno.filter(a => a.id_fracao === f.id_fracao);
      const avisosMensais = avisosFracao.filter(a => !ehDividaAnteriorAvulsa(a));
      const avisosDividaAnterior = avisosFracao.filter(ehDividaAnteriorAvulsa);
      let totalEmitido = 0;
      let totalLiquidado = 0;

      const mesesValues = meses.map((_, mIdx) => {
        // Pode haver mais do que um aviso para a mesma fração/mês (pagamento
        // dividido já Pago + emissão mensal regular Pendente do mesmo mês)
        // — se algum estiver Pago, o mês conta como pago, em vez de escolher
        // sempre o primeiro por ordem de carregamento.
        const avisosDoMes = avisosMensais.filter(a => mesReferenciaAviso(a).getMonth() === mIdx);
        const avisoMes = avisosDoMes.find(a => a.estado === "Pago") || avisosDoMes[0];
        if (!avisoMes) return "—";
        const valor = Number(avisoMes.valor || 0);
        totalEmitido += valor;
        sumMeses[mIdx] += valor;
        const pago = avisoMes.estado === "Pago";
        if (pago) totalLiquidado += valor;
        return `${valor.toFixed(2)} (${pago ? "Pago" : "Pendente"})`;
      });

      const dividaAnteriorPendente = avisosDividaAnterior
        .filter(a => a.estado !== "Pago")
        .reduce((s, a) => s + (Number(a.valor) || 0), 0);
      sumDividaAnterior += dividaAnteriorPendente;

      sumTotalEmitido += totalEmitido;
      sumTotalLiquidado += totalLiquidado;
      const saldoPendente = (totalEmitido - totalLiquidado) + dividaAnteriorPendente;
      sumSaldoPendente += saldoPendente;

      return [
        `Fração ${f.fracao_nome}`,
        f.piso || "—",
        f.proprietario?.nome || "Sem Proprietário",
        f.proprietario?.nif || "—",
        f.proprietario?.email || "—",
        `${perm}‰`,
        ...mesesValues,
        totalEmitido.toFixed(2),
        totalLiquidado.toFixed(2),
        dividaAnteriorPendente.toFixed(2),
        saldoPendente > 0.01 ? `-${saldoPendente.toFixed(2)}` : "0.00",
        saldoPendente > 0.01 ? "Em Dívida / Mora" : (totalEmitido > 0 ? "Regularizado (Em Dia)" : "Sem Emissões")
      ];
    });

    // Linha de totais
    const totalsRow = [
      "TOTAIS GLOBAIS",
      "—",
      "—",
      "—",
      "—",
      `${sumPermilagem}‰`,
      ...sumMeses.map(val => val.toFixed(2)),
      sumTotalEmitido.toFixed(2),
      sumTotalLiquidado.toFixed(2),
      sumDividaAnterior.toFixed(2),
      sumSaldoPendente > 0.01 ? `-${sumSaldoPendente.toFixed(2)}` : "0.00",
      sumSaldoPendente > 0.01 ? `Incumprimento: €${sumSaldoPendente.toFixed(2)}` : "100% Em Dia"
    ];

    rows.push(totalsRow);

        // Balancete sintético — só a partir de movimentos reais do ano; sem
    // isso não há despesas reais a mostrar (nunca se inventa uma rubrica).
    const movimentosAno = movimentos.filter(m => {
      if (!m?.data) return false;
      const d = new Date(m.data);
      return !isNaN(d.getTime()) && d.getFullYear() === anoNum;
    });

    // Workbook real com 2 folhas devidamente formatadas (cabeçalhos a negrito
    // com fundo, linhas alternadas, linha de totais destacada, larguras de
    // coluna automáticas, valores monetários como números com formato de
    // moeda) — antes gerava sempre um ".csv" em texto simples sem nenhuma
    // formatação, apesar do botão/nome do ficheiro dizerem "Excel". Pedido
    // explícito do administrador: todas as tabelas em Excel têm de sair
    // devidamente formatadas, com tabelas bem definidas.
    let ExcelJS: any;
    try {
      ExcelJS = (await import("exceljs")).default;
    } catch (errImport: any) {
      const ehFalhaDeChunk = /dynamically imported module|loading chunk|failed to fetch/i.test(errImport?.message || "");
      alert(ehFalhaDeChunk
        ? "Foi publicada uma nova versão da aplicação depois desta página ter aberto. Atualiza a página (F5) e tenta exportar outra vez."
        : "Ocorreu um erro ao preparar o ficheiro Excel.");
      return false;
    }

    const workbook = new ExcelJS.Workbook();
    workbook.creator = "CondoManager AI";
    workbook.created = new Date();

    const inserirLogo = (sheet: any) => {
      try {
        const base64Logo = (LOGO_HORIZONTAL_BASE64 || "").split(",")[1];
        if (base64Logo) {
          const imageId = workbook.addImage({ base64: base64Logo, extension: "png" });
          sheet.addImage(imageId, { tl: { col: 0, row: 0.1 }, ext: { width: 190, height: 46 } });
        }
      } catch (errLogo) {
        console.warn("[exportarBalanceteMapaAnualXLS] Não foi possível incluir o logótipo:", errLogo);
      }
      sheet.getRow(1).height = 20;
      sheet.getRow(2).height = 10;
    };

    // --- Folha 1: Mapa Anual de Quotas ---
    const sheet1 = workbook.addWorksheet("Mapa Anual de Quotas", { views: [{ showGridLines: false }] });
    const numCols1 = headers.length;
    inserirLogo(sheet1);

    sheet1.mergeCells(3, 1, 3, numCols1);
    const tituloCell1 = sheet1.getCell(3, 1);
    tituloCell1.value = `${predio.nome.toUpperCase() || "EDIFÍCIO"} — Mapa Anual de Quotas (12 Meses) — Exercício ${ano}`;
    tituloCell1.font = { bold: true, size: 13, color: { argb: "FF0F172A" } };

    sheet1.mergeCells(4, 1, 4, numCols1);
    const subtituloCell1 = sheet1.getCell(4, 1);
    subtituloCell1.value = `${predio.morada_linha1 || ""}, ${predio.localidade || ""}  |  NIF: ${predio.nif || "—"}  |  Emitido em ${new Date().toLocaleDateString("pt-PT")}`;
    subtituloCell1.font = { italic: true, size: 9, color: { argb: "FF64748B" } };

    const HEADER_ROW1 = 6;
    const headerRow1 = sheet1.getRow(HEADER_ROW1);
    headers.forEach((h, i) => {
      const cell = headerRow1.getCell(i + 1);
      cell.value = h;
      cell.font = { bold: true, size: 9, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF059669" } };
      cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
      cell.border = { bottom: { style: "medium", color: { argb: "FF047857" } } };
    });
    headerRow1.height = 30;

    // Colunas com valor monetário puro (sem sufixo "(Pago)"/"(Pendente)")
    // convertidas para número real com formato de moeda — as restantes
    // (meses, permilagem, situação) continuam texto, por combinarem valor
    // e estado na mesma célula.
    const idxTotalEmitido = headers.indexOf("Total Emitido (€)");
    const idxTotalLiquidado = headers.indexOf("Total Liquidado (€)");
    const idxDividaAnterior = headers.indexOf("Dívida de Anos Anteriores (€)");
    const idxSaldoPendente = headers.indexOf("Saldo Pendente / Dívida (€)");
    const colunasMonetarias = new Set([idxTotalEmitido, idxTotalLiquidado, idxDividaAnterior, idxSaldoPendente]);

    rows.forEach((row, rIdx) => {
      const isTotals = rIdx === rows.length - 1;
      const excelRow = sheet1.getRow(HEADER_ROW1 + 1 + rIdx);
      for (let cIdx = 0; cIdx < numCols1; cIdx++) {
        const val = row[cIdx] ?? "";
        const cell = excelRow.getCell(cIdx + 1);
        if (colunasMonetarias.has(cIdx)) {
          const num = Number(String(val).replace(/[€\s]/g, ""));
          cell.value = isNaN(num) ? val : num;
          cell.numFmt = '#,##0.00 "€"';
        } else {
          cell.value = val;
        }
        cell.font = { size: 8.5, bold: isTotals, color: { argb: isTotals ? "FF047857" : "FF1E293B" } };
        cell.alignment = { vertical: "middle", horizontal: colunasMonetarias.has(cIdx) ? "right" : (cIdx === 0 ? "left" : "center"), wrapText: false };
        cell.border = {
          top: { style: "hair", color: { argb: "FFE2E8F0" } },
          bottom: { style: isTotals ? "medium" : "hair", color: { argb: isTotals ? "FF047857" : "FFE2E8F0" } }
        };
        if (isTotals) {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFECFDF5" } };
        } else if (rIdx % 2 === 1) {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
        }
      }
    });

    headers.forEach((h, i) => {
      const maiorConteudo = rows.reduce((max, r) => Math.max(max, String(r[i] ?? "").length), h.length);
      sheet1.getColumn(i + 1).width = Math.min(Math.max(maiorConteudo + 2, 9), i === 0 ? 16 : 14);
    });
    sheet1.getColumn(3).width = 28;
    sheet1.getColumn(5).width = 26;
    sheet1.views = [{ state: "frozen", xSplit: 1, ySplit: HEADER_ROW1, showGridLines: false }];

    // --- Folha 2: Balancete Financeiro Sintético ---
    const sheet2 = workbook.addWorksheet("Balancete Sintético", { views: [{ showGridLines: false }] });
    inserirLogo(sheet2);

    sheet2.mergeCells(3, 1, 3, 3);
    const tituloCell2 = sheet2.getCell(3, 1);
    tituloCell2.value = `Balancete Financeiro Sintético — Dados Reais de Movimentos — Exercício ${ano}`;
    tituloCell2.font = { bold: true, size: 12, color: { argb: "FF0F172A" } };

    const HEADER_ROW2 = 5;
    const headers2 = ["Rubrica", "Tipo", "Valor (€)"];
    const headerRow2 = sheet2.getRow(HEADER_ROW2);
    headers2.forEach((h, i) => {
      const cell = headerRow2.getCell(i + 1);
      cell.value = h;
      cell.font = { bold: true, size: 10, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF059669" } };
      cell.alignment = { vertical: "middle", horizontal: "center" };
      cell.border = { bottom: { style: "medium", color: { argb: "FF047857" } } };
    });
    headerRow2.height = 22;

    const rows2: [string, string, number][] = [];
    if (movimentosAno.length > 0) {
      const totalReceitas = movimentosAno.filter(m => m.tipo === "Receita").reduce((s, m) => s + (Number(m.valor) || 0), 0);
      const despesasPorCategoria: Record<string, number> = {};
      movimentosAno.filter(m => m.tipo === "Despesa").forEach(m => {
        const cat = m.categoria || "Outras Despesas";
        despesasPorCategoria[cat] = (despesasPorCategoria[cat] || 0) + (Number(m.valor) || 0);
      });
      const totalDespesas = Object.values(despesasPorCategoria).reduce((s, v) => s + v, 0);

      rows2.push(["Total de Quotas Liquidadas (avisos pagos)", "Receita", sumTotalLiquidado]);
      Object.entries(despesasPorCategoria).forEach(([cat, val]) => rows2.push([cat, "Despesa", val]));
      rows2.push(["TOTAL RECEITAS (Movimentos Reais)", "RECEITA", totalReceitas]);
      rows2.push(["TOTAL DESPESAS (Movimentos Reais)", "DESPESA", totalDespesas]);
      rows2.push(["SALDO LÍQUIDO DO EXERCÍCIO", "SALDO", totalReceitas - totalDespesas]);
    }

    if (rows2.length === 0) {
      sheet2.mergeCells(HEADER_ROW2 + 1, 1, HEADER_ROW2 + 1, 3);
      const semDadosCell = sheet2.getCell(HEADER_ROW2 + 1, 1);
      semDadosCell.value = `Sem movimentos lançados em ${ano} para calcular o balancete sintético de despesas.`;
      semDadosCell.font = { italic: true, size: 9.5, color: { argb: "FF64748B" } };
    } else {
      rows2.forEach((row, rIdx) => {
        const isTotalRow = /^TOTAL|^SALDO/.test(row[0]);
        const excelRow = sheet2.getRow(HEADER_ROW2 + 1 + rIdx);
        row.forEach((val, cIdx) => {
          const cell = excelRow.getCell(cIdx + 1);
          cell.value = val;
          if (cIdx === 2) cell.numFmt = '#,##0.00 "€"';
          cell.font = { size: 9.5, bold: isTotalRow, color: { argb: isTotalRow ? "FF047857" : "FF1E293B" } };
          cell.alignment = { vertical: "middle", horizontal: cIdx === 2 ? "right" : "left" };
          cell.border = {
            top: { style: "hair", color: { argb: "FFE2E8F0" } },
            bottom: { style: isTotalRow ? "medium" : "hair", color: { argb: isTotalRow ? "FF047857" : "FFE2E8F0" } }
          };
          if (isTotalRow) {
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFECFDF5" } };
          } else if (rIdx % 2 === 1) {
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
          }
        });
      });
    }

    sheet2.getColumn(1).width = 44;
    sheet2.getColumn(2).width = 14;
    sheet2.getColumn(3).width = 18;
    sheet2.views = [{ state: "frozen", ySplit: HEADER_ROW2, showGridLines: false }];

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const fileName = `Balancete_Mapa_Anual_Quotas_${predio.nome.replace(/\s+/g, "_")}_${ano}.xlsx`;
    downloadBlob(blob, fileName);
    return true;
  } catch (err) {
    console.error("Erro ao exportar Balancete / Mapa Anual:", err);
    alert("Ocorreu um erro ao exportar o Mapa Anual de Quotas.");
    return false;
  }
}

// ============================================================================
// EXPORTAÇÃO XLS DA SECÇÃO "2.1 QUOTAS ORDINÁRIAS & FUNDO DE RESERVA"
// ============================================================================
// Pedido explícito do administrador: o botão de exportar desta tabela estava
// a reutilizar exportarBalanceteMapaAnualXLS (o Mapa Anual de 12 meses, igual
// ao de outros relatórios de movimentos) em vez de exportar só o que está no
// ecrã — uma linha por fração com a quota do mês corrente (Ordinária + FCR)
// e o IBAN/referência de pagamento associados. Esta função gera exatamente
// isso, sem misturar com o histórico mensal de avisos.
export async function exportarQuotasOrdinariasFCRXLS(
  predio: Predio,
  linhas: {
    fracao: string;
    piso: string;
    condomino: string;
    email?: string;
    permilagem: number;
    quotaOrdinaria: number;
    fundoReserva: number;
    banco: string;
    iban: string;
    referencia: string;
  }[]
) {
  try {
    let ExcelJS: any;
    try {
      ExcelJS = (await import("exceljs")).default;
    } catch (errImport: any) {
      const ehFalhaDeChunk = /dynamically imported module|loading chunk|failed to fetch/i.test(errImport?.message || "");
      alert(ehFalhaDeChunk
        ? "Foi publicada uma nova versão da aplicação depois desta página ter aberto. Atualiza a página (F5) e tenta exportar outra vez."
        : "Ocorreu um erro ao preparar o ficheiro Excel.");
      return false;
    }

    const workbook = new ExcelJS.Workbook();
    workbook.creator = "CondoManager AI";
    workbook.created = new Date();

    const sheet = workbook.addWorksheet("Quotas Ordinárias & FCR", { views: [{ showGridLines: false }] });

    try {
      const base64Logo = (LOGO_HORIZONTAL_BASE64 || "").split(",")[1];
      if (base64Logo) {
        const imageId = workbook.addImage({ base64: base64Logo, extension: "png" });
        sheet.addImage(imageId, { tl: { col: 0, row: 0.1 }, ext: { width: 190, height: 46 } });
      }
    } catch (errLogo) {
      console.warn("[exportarQuotasOrdinariasFCRXLS] Não foi possível incluir o logótipo:", errLogo);
    }
    sheet.getRow(1).height = 20;
    sheet.getRow(2).height = 10;

    const headers = ["Fração", "Piso", "Condómino", "Email", "Permilagem (‰)", "Quota Ordinária (€)", "Fundo de Reserva (€)", "Total a Pagar (€)", "Conta / Banco", "IBAN", "Referência Pagamento"];
    const numCols = headers.length;
    const mesAno = new Date().toLocaleDateString("pt-PT", { month: "long", year: "numeric" });

    sheet.mergeCells(3, 1, 3, numCols);
    const tituloCell = sheet.getCell(3, 1);
    tituloCell.value = `${(predio.nome || "EDIFÍCIO").toUpperCase()} — Quotas Ordinárias & Fundo de Reserva — ${mesAno}`;
    tituloCell.font = { bold: true, size: 13, color: { argb: "FF0F172A" } };

    sheet.mergeCells(4, 1, 4, numCols);
    const subtituloCell = sheet.getCell(4, 1);
    subtituloCell.value = `${predio.morada_linha1 || ""}, ${predio.localidade || ""}  |  NIF: ${predio.nif || "—"}  |  Emitido em ${new Date().toLocaleDateString("pt-PT")}`;
    subtituloCell.font = { italic: true, size: 9, color: { argb: "FF64748B" } };

    const HEADER_ROW = 6;
    const headerRow = sheet.getRow(HEADER_ROW);
    headers.forEach((h, i) => {
      const cell = headerRow.getCell(i + 1);
      cell.value = h;
      cell.font = { bold: true, size: 9, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF059669" } };
      cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
      cell.border = { bottom: { style: "medium", color: { argb: "FF047857" } } };
    });
    headerRow.height = 26;

    const rows: (string | number)[][] = linhas.map(l => [
      `Fração ${l.fracao}`,
      l.piso || "—",
      l.condomino || "Sem Proprietário",
      l.email || "—",
      l.permilagem,
      Number(l.quotaOrdinaria.toFixed(2)),
      Number(l.fundoReserva.toFixed(2)),
      Number((l.quotaOrdinaria + l.fundoReserva).toFixed(2)),
      l.banco || "Conta Geral",
      l.iban || "—",
      l.referencia
    ]);

    const totalPermilagem = linhas.reduce((s, l) => s + (Number(l.permilagem) || 0), 0);
    const totalOrdinaria = linhas.reduce((s, l) => s + l.quotaOrdinaria, 0);
    const totalFCR = linhas.reduce((s, l) => s + l.fundoReserva, 0);
    const totalGeral = totalOrdinaria + totalFCR;
    rows.push(["TOTAL GLOBAL", "—", "—", "—", totalPermilagem, Number(totalOrdinaria.toFixed(2)), Number(totalFCR.toFixed(2)), Number(totalGeral.toFixed(2)), "—", "—", "—"]);

    const colunasMonetarias = new Set([5, 6, 7]);
    rows.forEach((row, rIdx) => {
      const isTotals = rIdx === rows.length - 1;
      const excelRow = sheet.getRow(HEADER_ROW + 1 + rIdx);
      for (let cIdx = 0; cIdx < numCols; cIdx++) {
        const val = row[cIdx] ?? "";
        const cell = excelRow.getCell(cIdx + 1);
        cell.value = val;
        if (colunasMonetarias.has(cIdx)) cell.numFmt = '#,##0.00 "€"';
        cell.font = { size: 8.5, bold: isTotals, color: { argb: isTotals ? "FF047857" : "FF1E293B" } };
        cell.alignment = { vertical: "middle", horizontal: (colunasMonetarias.has(cIdx) || cIdx === 4) ? "right" : (cIdx === 0 ? "left" : "center"), wrapText: false };
        cell.border = {
          top: { style: "hair", color: { argb: "FFE2E8F0" } },
          bottom: { style: isTotals ? "medium" : "hair", color: { argb: isTotals ? "FF047857" : "FFE2E8F0" } }
        };
        if (isTotals) {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFECFDF5" } };
        } else if (rIdx % 2 === 1) {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
        }
      }
    });

    headers.forEach((h, i) => {
      const maiorConteudo = rows.reduce((max, r) => Math.max(max, String(r[i] ?? "").length), h.length);
      sheet.getColumn(i + 1).width = Math.min(Math.max(maiorConteudo + 2, 10), 30);
    });
    sheet.getColumn(3).width = 26;
    sheet.getColumn(4).width = 24;
    sheet.getColumn(10).width = 24;
    sheet.views = [{ state: "frozen", xSplit: 1, ySplit: HEADER_ROW, showGridLines: false }];

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const fileName = `Quotas_Ordinarias_FCR_${predio.nome.replace(/\s+/g, "_")}.xlsx`;
    downloadBlob(blob, fileName);
    return true;
  } catch (err) {
    console.error("Erro ao exportar Quotas Ordinárias & FCR:", err);
    alert("Ocorreu um erro ao exportar as Quotas Ordinárias & Fundo de Reserva.");
    return false;
  }
}

// ============================================================================
// GERADOR OFICIAL DE CONVOCATÓRIA DE ASSEMBLEIA GERAL EM PDF (LEI N.º 8/2022)
// ============================================================================
export function gerarConvocatoriaOficialPDF(
  predio: Predio,
  reuniao: Reuniao,
  fracoes: Fracao[],
  administradorNome: string = "A Administração do Condomínio",
  devolverDoc?: boolean
) {
  try {
    const doc = new jsPDF({
      orientation: "portrait",
      unit: "mm",
      format: "a4"
    });
    doc.setLanguage("pt");

    // Watermark & Header with Logo
    let y = addPdfHeaderWithLogo(doc, predio.nome);

    // Document Main Title Box
    doc.setFillColor(15, 23, 42); // Slate 900
    doc.rect(14, y, 182, 12, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text("CONVOCATÓRIA DE ASSEMBLEIA GERAL DE CONDÓMINOS", 105, y + 7.5, { align: "center" });
    y += 16;

    // Subtitle Legal Framing
    doc.setTextColor(71, 85, 105);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.text(
      "(Nos termos e para os efeitos do Artigo 1432.º do Código Civil e Decreto-Lei n.º 268/94, com a redação da Lei n.º 8/2022)",
      105,
      y,
      { align: "center" }
    );
    y += 6;

    // Formal Introduction Box — altura calculada a partir do texto real (em
    // vez de um valor fixo) para não reservar mais espaço do que o
    // necessário, já que isso é o que sobra para a Ordem de Trabalhos caber
    // numa só página.
    doc.setTextColor(30, 41, 59);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    const introText =
      `Exmos.(as) Senhores(as) Condóminos(as) e Proprietários(as) do Condomínio do Edifício ${predio.nome || "identificado em epígrafe"}, ` +
      `sito em ${predio.morada_linha1 || "na morada do edifício"}, ${predio.num_porta ? `Nº ${predio.num_porta}, ` : ""}${predio.localidade || ""}. ` +
      `Vimos por este meio convocar V. Exas. para a reunião da Assembleia Geral de Condóminos, que se realizará nos seguintes termos:`;

    const splitIntro = doc.splitTextToSize(introText, 174);
    const introBoxHeight = Math.max(16, doc.getTextDimensions(splitIntro).h + 8);

    doc.setFillColor(248, 250, 252);
    doc.roundedRect(14, y, 182, introBoxHeight, 2, 2, "F");
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(14, y, 182, introBoxHeight, 2, 2, "S");
    doc.text(splitIntro, 18, y + 5);
    y += introBoxHeight + 4;

    // SECTION 1: DATA, HORA E LOCAL (1ª E 2ª CONVOCATÓRIA)
    doc.setFillColor(15, 23, 42); // Slate 900 CondoManager AI
    doc.roundedRect(14, y, 182, 6, 1, 1, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("1. DATA, HORA E LOCAL DA SESSÃO", 18, y + 4.2);
    y += 9;

    // Helper calculate 30m later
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
    const horaSegunda = somarMinutos(reuniao.hora, 30);

    const temPlataforma = true;
    const boxHeight = temPlataforma ? 32 : 28;

    doc.setFillColor(248, 250, 252);
    doc.roundedRect(14, y, 182, boxHeight, 2, 2, "F");
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(14, y, 182, boxHeight, 2, 2, "S");

    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.text("• DATA DA ASSEMBLEIA:", 18, y + 6);
    doc.setFont("helvetica", "normal");
    doc.text(`${reuniao.data}`, 65, y + 6);

    doc.setFont("helvetica", "bold");
    doc.text("• 1.ª CONVOCATÓRIA:", 18, y + 11.5);
    doc.setFont("helvetica", "normal");
    doc.text(`${reuniao.hora} horas (com quórum superior a 500‰ do capital)`, 65, y + 11.5);

    doc.setFont("helvetica", "bold");
    doc.setTextColor(4, 120, 87); // Emerald 700 CondoManager AI
    doc.text("• 2.ª CONVOCATÓRIA:", 18, y + 17);
    doc.setFont("helvetica", "normal");
    doc.text(`${horaSegunda} horas (deliberando com qualquer quórum presente)`, 65, y + 17);

    doc.setFont("helvetica", "bold");
    doc.setTextColor(15, 23, 42);
    doc.text("• LOCAL DA REUNIÃO:", 18, y + 22.5);
    doc.setFont("helvetica", "normal");
    doc.text(`${reuniao.local_reuniao || "Sala de Condomínio / Ligação Zoom"}`, 65, y + 22.5);

    doc.setFont("helvetica", "bold");
    doc.setTextColor(4, 120, 87); // Emerald 700 CondoManager AI
    doc.text("• VOTAÇÃO & SONDAGEM:", 18, y + 28);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(15, 23, 42);
    doc.text("https://bentorodrigues2.condomanagerai.com (Sondagem & Votação Online)", 65, y + 28);

    y += boxHeight + 4;

    // Se Videoconferência
    if (reuniao.isVideoconferencia) {
      doc.setFillColor(236, 253, 245); // Emerald 50
      doc.setDrawColor(167, 243, 208); // Emerald 200
      doc.roundedRect(14, y, 182, 14, 2, 2, "FD");

      doc.setTextColor(4, 120, 87); // Emerald 700 CondoManager AI
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8.5);
      doc.text("SESSÃO COM TRANSMISSÃO POR VÍDEO-CONFERÊNCIA (Lei n.º 8/2022):", 18, y + 5);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(15, 23, 42);
      doc.text(`Plataforma: ${reuniao.plataformaVideoconferencia || "Google Meet / Zoom"} | Link: ${reuniao.linkVideoconferencia || "https://bentorodrigues2.condomanagerai.com"}`, 18, y + 10);
      y += 17;
    }

    // SECTION 2: ORDEM DE TRABALHOS (ORDENS DO DIA)
    // A convocatória tem de caber sempre numa única página (só o Anexo de
    // Procuração fica à parte) — e a Ordem de Trabalhos é o único bloco de
    // comprimento imprevisível (pode ter só 3 pontos ou, como aqui, vários
    // pontos com sub-alíneas). Em vez de uma caixa/avanço fixos (que faziam
    // a Secção 3 ser desenhada por cima de texto da Secção 2 ainda a
    // "transbordar"), calcula-se primeiro quanto espaço sobra na página
    // depois de reservar o que as Secções 3 e 4 vão mesmo ocupar, e reduz-se
    // o tamanho de letra da Ordem de Trabalhos (nunca abaixo de 6.5pt) até o
    // texto caber nesse espaço.
    const ordensFormatted = reuniao.ordens_trabalho ||
      "1. Apreciação, discussão e votação do Relatório de Gestão e Contas do exercício;\n" +
      "2. Análise e aprovação do Orçamento Previsional de Despesas e Receitas;\n" +
      "3. Deliberação sobre obras de conservação, reparação e orçamentos de fornecedores;\n" +
      "4. Eleição ou renovação de mandato da Administração do Condomínio;\n" +
      "5. Outros assuntos de interesse geral para a gestão do edifício.";

    const notasLegais = [
      "a) Documentação de Suporte & Votação: O Relatório e Contas, Orçamento 2026/2027, Balancete e Sondagem de Presenças encontram-se na plataforma oficial https://bentorodrigues2.condomanagerai.com.",
      "b) Representação por Mandato (Procuração): O condómino impossibilitado de comparecer pode fazer-se representar por procurador (outro condómino ou terceiro idóneo), bastando preencher e assinar a minuta de procuração anexa.",
      "c) Força Executiva da Ata: Nos termos do Artigo 6.º do Decreto-Lei n.º 268/94, as atas das deliberações da assembleia constituem título executivo contra os proprietários relativamente às contribuições e despesas aprovadas."
    ];
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.8);
    const alturaNotasLegais = notasLegais.reduce((soma, nota) => soma + doc.splitTextToSize(nota, 180).length * 4 + 1.5, 0);

    const MAX_Y_PAGINA = 282;
    const alturaReservadaFixa =
      9 /* cabeçalho "2. ORDEM DE TRABALHOS" */ +
      9 /* cabeçalho "3. INFORMAÇÕES COMPLEMENTARES" */ +
      alturaNotasLegais +
      2 /* espaço após as notas legais */ +
      18 /* bloco de expedição + assinatura */ +
      8 /* padding interno da caixa da Ordem de Trabalhos */ +
      3 /* espaço entre a caixa da Ordem de Trabalhos e a Secção 3 */;
    const alturaDisponivelOrdens = MAX_Y_PAGINA - y - alturaReservadaFixa;

    // A altura real de um bloco de texto no jsPDF depende da métrica da
    // fonte, não é um múltiplo redondo do tamanho de letra — por isso usa-se
    // getTextDimensions (medição real) em vez de uma fórmula aproximada, que
    // deixava uma caixa maior do que o texto realmente precisa e um espaço
    // em branco visível antes da Secção 3. Prioridade é a convocatória
    // caber sempre numa única folha (só o Anexo fica à parte) — por isso o
    // tamanho de letra da Ordem de Trabalhos reduz-se até caber, com um
    // mínimo de 6.5pt para continuar legível mesmo numa Ordem do Dia muito
    // extensa (com vários pontos e sub-alíneas).
    let ordensFontSize = 8.5;
    doc.setFontSize(ordensFontSize);
    let splitOrdens = doc.splitTextToSize(ordensFormatted, 174);
    let alturaTextoOrdens = doc.getTextDimensions(splitOrdens).h;
    while (alturaTextoOrdens > alturaDisponivelOrdens && ordensFontSize > 6.5) {
      ordensFontSize -= 0.5;
      doc.setFontSize(ordensFontSize);
      splitOrdens = doc.splitTextToSize(ordensFormatted, 174);
      alturaTextoOrdens = doc.getTextDimensions(splitOrdens).h;
    }
    const ordensBoxHeight = Math.max(38, alturaTextoOrdens + 8);

    // Salvaguarda: tem de caber a Ordem de Trabalhos E tudo o que vem a
    // seguir (Secção 3 + assinatura) — não chega verificar só a caixa da
    // Ordem de Trabalhos, senão a Secção 3/assinatura podiam acabar por
    // ultrapassar o fundo da folha. Só dispara em casos extremos, já que a
    // letra já foi reduzida acima até ao mínimo (6.5pt) para caber tudo
    // numa única página.
    const alturaRestoAposOrdens = 9 /* cabeçalho Secção 3 */ + alturaNotasLegais + 2 + 19.5 /* assinatura */;
    if (y + 9 + ordensBoxHeight + 3 + alturaRestoAposOrdens > 290) {
      doc.addPage();
      addPdfWatermark(doc);
      y = addPdfHeaderWithLogo(doc, predio.nome);
    }

    doc.setFillColor(15, 23, 42); // Slate 900
    doc.roundedRect(14, y, 182, 6, 1, 1, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("2. ORDEM DE TRABALHOS (ORDEM DO DIA)", 18, y + 4.2);
    y += 9;

    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(14, y, 182, ordensBoxHeight, 2, 2, "S");

    doc.setTextColor(30, 41, 59);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(ordensFontSize);
    doc.text(splitOrdens, 18, y + 6);
    y += ordensBoxHeight + 3;

    // SECTION 3: INFORMAÇÕES LEGAIS, QUÓRUM E DOCUMENTAÇÃO
    doc.setFillColor(15, 23, 42); // Slate 900 CondoManager AI
    doc.roundedRect(14, y, 182, 6, 1, 1, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("3. INFORMAÇÕES COMPLEMENTARES & DISPONIBILIDADE DOCUMENTAL", 18, y + 4.2);
    y += 9;

    doc.setTextColor(51, 65, 85);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.8);
    notasLegais.forEach(nota => {
      const splitNota = doc.splitTextToSize(nota, 180);
      doc.text(splitNota, 15, y);
      y += (splitNota.length * 4) + 1.5;
    });

    y += 2;

    // SECTION 4: DATA DE EXPEDIÇÃO & ASSINATURA DA ADMINISTRAÇÃO
    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.text(`Expedido em ${predio.localidade || "Portugal"}, aos ${new Date().toLocaleDateString("pt-PT")}`, 15, y + 5);

    doc.text("A Administração do Condomínio:", 130, y + 5);
    // Assinatura digital real quando existir (guardada em
    // predio.patrimonio.assinatura_admin_base64, já usada em recibos/notas
    // de cobrança/correspondência) — só cai para o traço em branco se não
    // houver assinatura ou a imagem falhar.
    {
      const assinaturaAdminConv = (predio.patrimonio as any)?.assinatura_admin_base64;
      let assinaturaDesenhada = false;
      if (assinaturaAdminConv && String(assinaturaAdminConv).startsWith("data:image")) {
        try {
          doc.addImage(assinaturaAdminConv, "PNG", 128, y + 5, 45, 11);
          assinaturaDesenhada = true;
        } catch (e) {
          console.warn("Não foi possível incluir a assinatura digital na convocatória:", e);
        }
      }
      if (!assinaturaDesenhada) {
        doc.line(125, y + 16, 190, y + 16);
      }
    }
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.text(`(${administradorNome || "Administrador em Funções"})`, 130, y + 19.5);

    // ==========================================
    // PAGE 2: MINUTA DE PROCURAÇÃO (ANEXO DESTACÁVEL)
    // ==========================================
    doc.addPage();
    addPdfWatermark(doc);
    let y2 = addPdfHeaderWithLogo(doc, predio.nome);

    doc.setFillColor(15, 23, 42);
    doc.rect(14, y2, 182, 10, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.text("ANEXO: MINUTA DE PROCURAÇÃO / DELEGAÇÃO DE VOTO", 105, y2 + 6.5, { align: "center" });
    y2 += 15;

    doc.setTextColor(71, 85, 105);
    doc.setFont("helvetica", "italic");
    doc.setFontSize(8);
    doc.text("Preencha este formulário caso pretenda fazer-se representar por outrem na Assembleia Geral de Condóminos.", 105, y2, { align: "center" });
    y2 += 8;

    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(148, 163, 184);
    doc.rect(14, y2, 182, 165, "S");

    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);

    let procY = y2 + 10;
    doc.text("Eu, abaixo-assinado(a):", 20, procY);
    procY += 7;
    doc.text("Nome Completo: _________________________________________________________________________", 20, procY);
    procY += 7;
    doc.text("Portador(a) do Cartão de Cidadão / NIF N.º: _______________________________________________", 20, procY);
    procY += 7;
    doc.text(`Na qualidade de proprietário(a) da Fração Autónoma: "______", Piso: ______`, 20, procY);
    procY += 7;
    doc.text(`Do Condomínio do Edifício: ${predio.nome || "identificado na presente convocatória"}`, 20, procY);
    procY += 12;

    doc.setFont("helvetica", "bold");
    doc.text("CONFIRO PELO PRESENTE DOCUMENTO PODERES DE REPRESENTAÇÃO A:", 20, procY);
    procY += 8;
    doc.setFont("helvetica", "normal");
    doc.text("Sr.(a): ________________________________________________________________________________", 20, procY);
    procY += 7;
    doc.text("Portador(a) do Documento de Identificação / NIF: _________________________________________", 20, procY);
    procY += 10;

    const mandatoText =
      `Para que em meu nome e em minha representação assista, vote e delibere sobre todos os pontos constantes da Ordem do Dia ` +
      `da Assembleia Geral de Condóminos a realizar no dia ${reuniao.data}, pelas ${reuniao.hora} horas (ou em segunda convocatória), ` +
      `podendo assinar a respetiva folha de presenças e exercer todos os direitos decorrentes da titularidade da referida fração autónoma.`;
    const splitMandato = doc.splitTextToSize(mandatoText, 170);
    doc.text(splitMandato, 20, procY);
    procY += (splitMandato.length * 5) + 8;

    // Observações / sentido de voto — permite ao condómino que se faz
    // representar deixar por escrito a sua opinião ou instruções de voto
    // em pontos específicos da Ordem do Dia, mesmo não estando presente.
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.text("OBSERVAÇÕES / SENTIDO DE VOTO RECOMENDADO (opcional):", 20, procY);
    procY += 5;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text("Pode aqui deixar a sua opinião ou instruções de voto em pontos específicos da Ordem do Dia, mesmo fazendo-se representar.", 20, procY);
    procY += 6;
    doc.setTextColor(15, 23, 42);
    doc.line(20, procY, 184, procY);
    procY += 7;
    doc.line(20, procY, 184, procY);
    procY += 7;
    doc.line(20, procY, 184, procY);
    procY += 9;

    doc.setFontSize(9);
    doc.text("Data: ____ / ____ / ______", 20, procY);
    doc.text("Assinatura do(a) Condómino(a) Mandante:", 100, procY);
    doc.line(100, procY + 12, 180, procY + 12);
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text("(Assinatura conforme Cartão de Cidadão ou Validação Digital)", 100, procY + 16);

    // Seal Footer
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(`CONDOMANAGER AI - SISTEMA INTEGRADO DE GESTÃO DE CONDOMÍNIOS | CONVOCATÓRIA OFICIAL`, 105, 288, { align: "center" });

    const fileName = `Convocatoria_Assembleia_${predio.nome.replace(/\s+/g, "_")}_${reuniao.data.replace(/\//g, "-")}.pdf`;
    if (devolverDoc) return doc;
    const blob = doc.output("blob");
    downloadBlob(blob, fileName);
    return true;
  } catch (err) {
    console.error("Erro ao gerar Convocatória em PDF:", err);
    if (typeof alert !== "undefined") alert("Ocorreu um erro ao gerar a Convocatória em PDF.");
    return false;
  }
}

/**
 * Gera o Cartão Postal Oficial de Felicitações de Aniversário (A5 Paisagem)
 * com design sofisticado CondoManager AI
 */
export function gerarCartaoAniversarioCondominoPDF(
  destinatarioNome: string = "Ana Silva",
  predioNome: string = "Condomínio Edifício Estrela da Barra",
  administradorNome: string = "José Carlos Guerra",
  devolverDoc?: boolean
) {
  try {
    const doc = new jsPDF({
      orientation: "landscape",
      unit: "mm",
      format: "a5" // 210 x 148 mm
    });
    doc.setLanguage("pt");

    // Fundo base e imagem de marca de água intimista (Bolo de Aniversário com Vela Acesa)
    doc.setFillColor(255, 255, 255);
    doc.rect(0, 0, 210, 148, "F");

    if (BIRTHDAY_WATERMARK_BASE64) {
      try {
        doc.addImage(BIRTHDAY_WATERMARK_BASE64, "JPEG", 0, 0, 210, 148);
      } catch (e) {
        console.warn("Aviso ao desenhar marca de água de aniversário:", e);
      }
    }

    // Moldura exterior nobre CondoManager AI (Deep Slate / Navy)
    doc.setDrawColor(15, 23, 42); // Slate-900 / Deep Navy
    doc.setLineWidth(0.65);
    doc.roundedRect(8, 8, 194, 132, 4, 4, "S");

    // Moldura interior em tom institucional CondoManager AI (Sky Blue)
    doc.setDrawColor(2, 132, 199); // Sky-600
    doc.setLineWidth(0.35);
    doc.roundedRect(11, 11, 188, 126, 2, 2, "S");

    // Detalhes decorativos nos 4 cantos
    const corners = [
      [11, 11],
      [199, 11],
      [11, 137],
      [199, 137]
    ];
    doc.setFillColor(2, 132, 199);
    corners.forEach(([cx, cy]) => {
      doc.circle(cx, cy, 1.2, "F");
    });

    // Topo: Nome do Edifício em Destaque Institucional
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.setTextColor(15, 23, 42); // Slate-900
    doc.text(predioNome.toUpperCase(), 105, 20, { align: "center" });

    // Linha divisória fina com detalhe central CondoManager AI
    doc.setDrawColor(2, 132, 199);
    doc.setLineWidth(0.35);
    doc.line(65, 23.5, 145, 23.5);
    doc.circle(105, 23.5, 1, "F");

    // Destaque do Título de Aniversário nas cores CondoManager AI
    doc.setFont("helvetica", "bold");
    doc.setFontSize(22);
    doc.setTextColor(15, 23, 42); // Slate-900
    doc.text("FELIZ ANIVERSÁRIO!", 105, 36, { align: "center" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(71, 85, 105); // Slate-600
    doc.text("Hoje é um dia de celebração muito especial para a nossa comunidade", 105, 42.5, { align: "center" });

    // Caixa de Destinatário com Fundo Suave e Borda Sky CondoManager AI
    doc.setFillColor(240, 249, 255); // Sky-50
    doc.roundedRect(36, 48.5, 138, 12.5, 3, 3, "F");
    doc.setDrawColor(2, 132, 199); // Sky-600
    doc.setLineWidth(0.35);
    doc.roundedRect(36, 48.5, 138, 12.5, 3, 3, "S");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.setTextColor(11, 20, 38); // Deep Navy
    doc.text(`Exmo.(a) Sr.(a) ${destinatarioNome},`, 105, 56.5, { align: "center" });

    // Mensagem de Votos e Cordialidade
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(30, 41, 59); // Slate-800

    const mensagemLinha1 = `A Administração e a equipa do ${predioNome} têm o enorme gosto de lhe desejar um Feliz Aniversário, com muita saúde, alegria e realizações pessoais junto de quem mais estima.`;
    const mensagemLinha2 = `Agradecemos o seu contributo diário para a harmonia e bom convívio no nosso edifício.`;

    const splitLinha1 = doc.splitTextToSize(mensagemLinha1, 160);
    doc.text(splitLinha1, 105, 70, { align: "center" });
    doc.text(mensagemLinha2, 105, 84, { align: "center" });

    // Chamada de Parabéns nas cores da identidade
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11.5);
    doc.setTextColor(2, 132, 199); // Sky-600 CondoManager AI
    doc.text("Parabéns pelo seu dia!", 105, 93, { align: "center" });

    // Selo Decorativo com Cores da Identidade CondoManager AI
    doc.setFillColor(241, 245, 249); // Slate-100
    doc.roundedRect(60, 98.5, 90, 8, 2, 2, "F");
    doc.setDrawColor(186, 230, 253); // Sky-200
    doc.setLineWidth(0.3);
    doc.roundedRect(60, 98.5, 90, 8, 2, 2, "S");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(2, 132, 199); // Sky-600
    doc.text("VOTOS DE FELICIDADES & HARMONIA", 105, 104, { align: "center" });

    // Despedida e Assinatura Oficial
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text("Com as mais calorosas saudações,", 105, 113, { align: "center" });

    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text(administradorNome, 105, 118.5, { align: "center" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(`A Administração do ${predioNome}`, 105, 123.5, { align: "center" });

    if (devolverDoc) return doc;

    // Download do postal
    const blob = doc.output("blob");
    downloadBlob(blob, `Cartao_Aniversario_Condomino.pdf`);
    return true;
  } catch (err) {
    console.error("Erro ao gerar Cartão de Aniversário PDF:", err);
    if (typeof alert !== "undefined") alert("Ocorreu um erro ao gerar o Cartão de Aniversário.");
    return false;
  }
}

/**
 * Gerador de PDF Oficial: Notificação de Dívida / Carta de Interpelação
 * Layout Oficial CondoManager AI com Marca de Água e Título Executivo
 */
export function gerarNotificacaoDividaPDF(
  proprietarioNome: string = "Carlos Administrador",
  fracaoNome: string = "Fração B",
  valorDivida: string = "247,50",
  predioNome: string = "Condomínio Edifício Estrela da Barra",
  predioNif: string = "900 123 456",
  ibanPagamento: string = "PT50 0035 0123 4567 8901 2344 5",
  devolverDoc?: boolean,
  incluirJurosMora?: boolean,
  taxaJurosMora?: number,
  valorJurosMora?: number
) {
  try {
    const doc = new jsPDF({
      orientation: "portrait",
      unit: "mm",
      format: "a4"
    });
    doc.setLanguage("pt");

    let y = addPdfHeaderWithLogo(doc, predioNome);

    // Banner de Título Principal
    doc.setFillColor(15, 23, 42); // Slate 900
    doc.rect(14, y, 182, 11, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.text("NOTIFICAÇÃO FORMAL DE DÍVIDA & CONSTITUIÇÃO EM MORA", 105, y + 7, { align: "center" });
    y += 15;

    // Enquadramento Legal
    doc.setTextColor(71, 85, 105);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.text(
      "(Artigo 1424.º-B do Código Civil e Artigo 6.º do Decreto-Lei n.º 268/94 - Força de Título Executivo)",
      105,
      y,
      { align: "center" }
    );
    y += 6;

    // Caixa de Dados do Destinatário
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(14, y, 182, 22, 2, 2, "F");
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(14, y, 182, 22, 2, 2, "S");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    doc.text(`Destinatário: ${proprietarioNome}`, 18, y + 6);
    doc.text(`Fração Implicada: ${fracaoNome} (Fração Autónoma do Prédio)`, 18, y + 11);
    doc.text(`Edifício: ${predioNome} | NIF: ${predioNif}`, 18, y + 16);
    doc.text(`Data de Notificação: ${new Date().toLocaleDateString("pt-PT")}`, 130, y + 6);
    doc.text(`Prazo Legal: 15 Dias de Calendário`, 130, y + 11);
    y += 28;

    // Discriminação do Débito
    doc.setFillColor(241, 245, 249);
    doc.rect(14, y, 182, 7, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text("DISCRIMINAÇÃO DAS QUOTAS E VALORES EM MORA", 18, y + 5);
    y += 10;

    // valorDivida pode chegar como número (chamador real) ou string em
    // formato PT "1.234,56" (vírgula decimal) — só quando há vírgula é que
    // o ponto conta como separador de milhares; caso contrário é o próprio
    // separador decimal (ex.: "150.00" vindo de Number.toFixed(2)).
    const valorDividaStr = String(valorDivida).trim();
    const valorBaseNum = valorDividaStr.includes(",")
      ? parseFloat(valorDividaStr.replace(/\./g, "").replace(",", ".")) || 0
      : parseFloat(valorDividaStr) || 0;
    const jurosNum = incluirJurosMora ? (valorJurosMora || 0) : 0;
    const totalNum = valorBaseNum + jurosNum;
    const formatarEuro = (v: number) => v.toFixed(2).replace(".", ",");

    const linhas: { desc: string; val: string }[] = [
      { desc: "Quotas de Condomínio em Mora (capital em dívida)", val: `${formatarEuro(valorBaseNum)} €` }
    ];
    if (incluirJurosMora) {
      linhas.push({
        desc: `Despesas Administrativas de Notificação e Juros de Mora Legais (${taxaJurosMora || 0}% ao ano)`,
        val: `${formatarEuro(jurosNum)} €`
      });
    }

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(51, 65, 85);
    linhas.forEach((l) => {
      doc.text(l.desc, 18, y);
      doc.text(l.val, 190, y, { align: "right" });
      y += 5.5;
    });

    // Linha Totalizadora
    doc.setDrawColor(203, 213, 225);
    doc.line(14, y, 196, y);
    y += 5;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text("MONTANTE TOTAL PENDENTE:", 18, y);
    doc.setTextColor(185, 28, 28); // Red 700
    doc.text(`${formatarEuro(totalNum)} €`, 190, y, { align: "right" });
    y += 10;

    // Texto Legal & Interpelação
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text("TERMOS DA INTERPELAÇÃO:", 14, y);
    y += 5;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(51, 65, 85);
    const corpoAviso = 
      `1. Nos termos do Artigo 1424.º-B do Código Civil, fica V. Exa. interpelado(a) a proceder à liquidação voluntária do montante supra discriminado no prazo impreterível de 15 (quinze) dias de calendário a contar da receção desta missiva.\n` +
      `2. O pagamento deverá ser efetuado por transferência bancária para o IBAN Oficial do Condomínio: ${ibanPagamento}, indicando obrigatoriamente a referência da fração no descritivo do movimento.\n` +
      `3. Decorrido o prazo concedido sem que se verifique a liquidação ou formalização de acordo prévio, a ata da assembleia que aprovou as quotas serve de Título Executivo nos termos do Artigo 6.º do Decreto-Lei n.º 268/94, avançando o processo para cobrança judicial/executiva com imputação de custas e honorários.\n` +
      `4. A Administração mantém-se inteiramente disponível para acordar um plano de pagamentos fracionado, de modo a salvaguardar a regularidade orçamental do condomínio.`;

    const corpoLines = doc.splitTextToSize(corpoAviso, 182);
    doc.text(corpoLines, 14, y);
    y += corpoLines.length * 4.5 + 10;

    // Assinatura
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text("Pela Administração do Condomínio,", 14, y);
    y += 12;
    doc.setDrawColor(148, 163, 184);
    doc.line(14, y, 90, y);
    y += 4;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text("José Carlos Guerra • Administrador do Condomínio", 14, y);

    // Rodapé
    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184);
    doc.text("CondoManager AI • Documento Oficial com Certificação Digital e Força Executiva", 105, 285, { align: "center" });

    if (devolverDoc) return doc;
    const blob = doc.output("blob");
    downloadBlob(blob, "notificacao_formal_divida_titulo_executivo.pdf");
    return true;
  } catch (err) {
    console.error("Erro ao gerar Notificação de Dívida PDF:", err);
    if (typeof alert !== "undefined") alert("Ocorreu um erro ao gerar o documento de dívida.");
    return false;
  }
}

/**
 * Gerador de PDF Oficial: Ata Aprovada de Assembleia Geral
 * Layout Oficial CondoManager AI com Marca de Água e Assinaturas da Mesa
 */
// Cabeçalho simples, só texto (sem logótipo nem marca de água) — pedido
// especificamente para a Ata por ser um documento oficial nos termos do
// Código Civil/DL 268/94; os restantes documentos (recibos, notas de
// cobrança, etc.) continuam a usar addPdfHeaderWithLogo normalmente.
function addSimpleTextHeaderAta(doc: jsPDF, predioNome: string, predioNif: string): number {
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text(predioNome.toUpperCase().startsWith("CONDOMÍNIO") ? predioNome.toUpperCase() : `CONDOMÍNIO ${predioNome.toUpperCase()}`, 105, 14, { align: "center" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(`NIF: ${predioNif}`, 105, 19, { align: "center" });
  doc.setDrawColor(203, 213, 225);
  doc.line(14, 23, 196, 23);
  return 28;
}

export function gerarAtaAprovadaOficialPDF(
  ataNumero: string = "42",
  dataAssembleia: string = "15/09/2026",
  predioNome: string = "Condomínio Edifício Estrela da Barra",
  predioNif: string = "900 123 456",
  devolverDoc?: boolean,
  conteudoReal?: {
    ordemTrabalhos?: string;
    deliberacoes?: string;
    quorum?: string;
    mesaPresidente?: string;
    hora1?: string;
    hora2?: string;
    local?: string;
  }
) {
  try {
    const doc = new jsPDF({
      orientation: "portrait",
      unit: "mm",
      format: "a4"
    });
    doc.setLanguage("pt");

    let y = addSimpleTextHeaderAta(doc, predioNome, predioNif);

    // Banner Principal
    doc.setFillColor(15, 23, 42);
    doc.rect(14, y, 182, 11, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.text(`ATA N.º ${ataNumero} - ASSEMBLEIA GERAL ORDINÁRIA DE CONDÓMINOS`, 105, y + 7, { align: "center" });
    y += 15;

    // Enquadramento Legal
    doc.setTextColor(71, 85, 105);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.text(
      "(Redigida nos termos do Artigo 1432.º do Código Civil e Decreto-Lei n.º 268/94, com redação da Lei n.º 8/2022)",
      105,
      y,
      { align: "center" }
    );
    y += 6;

    // Caixa de Metadados da Sessão
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(14, y, 182, 22, 2, 2, "F");
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(14, y, 182, 22, 2, 2, "S");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    doc.text(`Edifício: ${predioNome} (NIF: ${predioNif})`, 18, y + 6);
    doc.text(`Data da Reunião: ${dataAssembleia} | 1.ª Conv.: ${conteudoReal?.hora1 || "20h30"} | 2.ª Conv.: ${conteudoReal?.hora2 || "21h00"}`, 18, y + 11);
    doc.text(`Local: ${conteudoReal?.local || "Sala de Condomínio & Plataforma https://bentorodrigues2.condomanagerai.com"}`, 18, y + 16);
    doc.text(`Quórum Verificado: ${conteudoReal?.quorum || "785,00"} ‰ do Capital`, 130, y + 6);
    doc.text(`Mesa: ${conteudoReal?.mesaPresidente || "José Carlos Guerra"} (Administração do Condomínio)`, 130, y + 11);
    y += 28;

    // Ordem de Trabalhos — usa o texto real editado pelo Administrador
    // (ver GestaoAssembleias.tsx, ordensTrabalho/ataTexto); o texto de
    // exemplo abaixo só é usado como demonstração quando não há dados reais.
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text("ORDEM DE TRABALHOS (CONFORME CONVOCATÓRIA):", 14, y);
    y += 5;

    const ordensTexto = conteudoReal?.ordemTrabalhos ||
      "1. Apresentação, discussão e votação do Relatório de Gestão e Contas do exercício transato.\n" +
      "2. Discussão e aprovação do Orçamento Previsional e Quotas para o exercício seguinte.\n" +
      "3. Plano de Manutenção Periódica e Conservação das Áreas Comuns.\n" +
      "4. Eleição / Recondução da Administração do Condomínio.";
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(51, 65, 85);
    const ordensLines = doc.splitTextToSize(ordensTexto, 178);
    doc.text(ordensLines, 18, y);
    y += ordensLines.length * 4.5 + 4;

    // Deliberações — idem, usa o texto real da ata editado pelo
    // Administrador (ataTexto), nunca um resumo inventado
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text("DELIBERAÇÕES E DECISÕES TOMADAS:", 14, y);
    y += 5;

    const delibs = conteudoReal?.deliberacoes ||
      `PONTO 1: O Relatório e Contas foi apresentado pela Administração. Colocado à votação, foi aprovado por maioria.\n\n` +
      `PONTO 2: Foi apresentado o Orçamento Previsional para o exercício seguinte, mantendo a dotação de 10% para o Fundo Comum de Reserva. Foi aprovado por unanimidade.\n\n` +
      `PONTO 3: Deliberações sobre manutenção e conservação das áreas comuns aprovadas conforme discutido em assembleia.\n\n` +
      `PONTO 4: Deliberada a recondução da Administração do Condomínio com agradecimento pelo trabalho desenvolvido.`;

    const delibLines = doc.splitTextToSize(delibs, 182);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(51, 65, 85);
    doc.text(delibLines, 14, y);
    y += delibLines.length * 4.5 + 8;

    // Encerramento Legal
    const fecho = "Nada mais havendo a tratar, foi dada por encerrada a sessão, lavrando-se a presente ata que, após lida e considerada conforme, vai ser assinada pela Mesa nos termos da lei.";
    const fechoLines = doc.splitTextToSize(fecho, 182);
    doc.text(fechoLines, 14, y);
    y += fechoLines.length * 4.5 + 14;

    // Assinatura — uma só linha, da Administração do Condomínio (não há
    // Presidente/Secretário separados quando é a própria Administração a
    // conduzir a Mesa, caso mais comum em condomínios de menor dimensão)
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.text("A Administração do Condomínio:", 105, y, { align: "center" });
    y += 12;
    doc.line(65, y, 145, y);
    y += 4;
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(conteudoReal?.mesaPresidente || "José Carlos Guerra", 105, y, { align: "center" });

    // Rodapé
    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184);
    doc.text("CondoManager AI • Ata Aprovada e Certificada Digitalmente • Registada no Arquivo Permanente", 105, 285, { align: "center" });

    if (devolverDoc) return doc;
    const blob = doc.output("blob");
    downloadBlob(blob, `ata_n${ataNumero}_assinada_mesa.pdf`);
    return true;
  } catch (err) {
    console.error("Erro ao gerar Ata PDF:", err);
    if (typeof alert !== "undefined") alert("Ocorreu um erro ao gerar a Ata.");
    return false;
  }
}

/**
 * Gerador de PDF Oficial: Declaração / Participação de Sinistro à Seguradora
 * Layout Oficial CondoManager AI com Marca de Água e Peritagem
 */
export function gerarParticipacaoSinistroPDF(
  numeroSinistro: string = "SIN-2026-014",
  apoliceNumero: string = "847291039",
  seguradoraNome: string = "Fidelidade - Companhia de Seguros, S.A.",
  predioNome: string = "Condomínio Edifício Estrela da Barra",
  predioNif: string = "900 123 456",
  devolverDoc?: boolean,
  administradorNomeSinistro?: string,
  assinaturaAdminBase64?: string
) {
  try {
    const doc = new jsPDF({
      orientation: "portrait",
      unit: "mm",
      format: "a4"
    });
    doc.setLanguage("pt");

    let y = addPdfHeaderWithLogo(doc, predioNome);

    // Banner Principal
    doc.setFillColor(15, 23, 42);
    doc.rect(14, y, 182, 11, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.text("PARTICIPAÇÃO FORMAL DE SINISTRO - SEGURO MULTIRRISCOS", 105, y + 7, { align: "center" });
    y += 15;

    // Subtítulo
    doc.setTextColor(71, 85, 105);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.text(
      `Comunicação Oficial à Entidade Seguradora • Processo Registado #${numeroSinistro}`,
      105,
      y,
      { align: "center" }
    );
    y += 6;

    // Caixa de Dados da Apólice e Seguradora
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(14, y, 182, 24, 2, 2, "F");
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(14, y, 182, 24, 2, 2, "S");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    doc.text(`Entidade Seguradora: ${seguradoraNome}`, 18, y + 6);
    doc.text(`Apólice Multirriscos Condomínio: N.º ${apoliceNumero}`, 18, y + 11);
    doc.text(`Tomador do Seguro: ${predioNome} (NIF: ${predioNif})`, 18, y + 16);
    doc.text(`Morada do Edifício: Rua Bento Rodrigues, 2`, 18, y + 21);
    doc.text(`N.º Sinistro Interno: #${numeroSinistro}`, 130, y + 6);
    doc.text(`Data do Evento: 28/08/2026`, 130, y + 11);
    doc.text(`Prioridade: Urgente / Água`, 130, y + 16);
    y += 30;

    // Caracterização da Ocorrência
    doc.setFillColor(241, 245, 249);
    doc.rect(14, y, 182, 7, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text("DESCRIÇÃO CIRCUNSTANCIADA DO SINISTRO", 18, y + 5);
    y += 10;

    const descr = 
      `1. Natureza do Sinistro: Danos por Água decorrentes de rutura repentina na tubagem da coluna montante de abastecimento geral, ao nível do patamar do Piso 2.\n` +
      `2. Medidas Cautelares Imediatas: Corte imediato da válvula de seccionamento geral pelo piquete de manutenção às 18h40, mitigando alagamentos suplementares e salvaguardando o poço dos elevadores.\n` +
      `3. Extensão dos Danos Identificados: Infiltração profunda nas paredes comuns do patamar, descolamento de estuque e pintura antifúngica no teto do piso 1, além de danos pontuais no rodapé da Fração C adjacente.\n` +
      `4. Estimativa Preliminar de Prejuízos: 1.850,00 € (mil oitocentos e cinquenta euros), englobando substituição de troço de coluna em multicamada, trabalhos de secagem desumidificadora e reposição de revestimentos.`;

    const descrLines = doc.splitTextToSize(descr, 182);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(51, 65, 85);
    doc.text(descrLines, 14, y);
    y += descrLines.length * 4.5 + 8;

    // Documentação Instrutória Anexa
    doc.setFillColor(241, 245, 249);
    doc.rect(14, y, 182, 7, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text("DOCUMENTAÇÃO TÉCNICA E PROBATÓRIA JUNTA", 18, y + 5);
    y += 10;

    const anexos = [
      "• Auto de vistoria técnica preliminar elaborado pela equipa de piquete.",
      "• Reportagem fotográfica de alta resolução comprovando o ponto de rotura e danos colaterais (8 fotografias).",
      "• Orçamento detalhado da empresa técnica credenciada para reparação definitiva.",
      "• Declaração de conformidade da manutenção das partes comuns."
    ];
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(51, 65, 85);
    anexos.forEach(a => {
      doc.text(a, 18, y);
      y += 5;
    });
    y += 6;

    // Pedido de Peritagem
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text("SOLICITAÇÃO À SEGURADORA:", 14, y);
    y += 5;
    doc.setFont("helvetica", "normal");
    doc.text("Solicita-se a nomeação urgente de perito avaliador para verificação no local ou autorização para início imediato dos trabalhos de reparação urgente.", 14, y);
    y += 12;

    // Assinatura
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.text("Pela Administração do Condomínio,", 14, y);
    y += 10;
    // Assinatura digital real quando fornecida (predio.patrimonio.assinatura_admin_base64),
    // mesmo padrão já usado em recibos/notas de cobrança/correspondência —
    // só cai para o traço em branco se não houver assinatura.
    let assinaturaSinistroDesenhada = false;
    if (assinaturaAdminBase64 && assinaturaAdminBase64.startsWith("data:image")) {
      try {
        doc.addImage(assinaturaAdminBase64, "PNG", 14, y - 9, 45, 11);
        assinaturaSinistroDesenhada = true;
      } catch (e) {
        console.warn("Não foi possível incluir a assinatura digital na participação de sinistro:", e);
      }
    }
    if (!assinaturaSinistroDesenhada) {
      doc.line(14, y, 85, y);
    }
    y += 4;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(administradorNomeSinistro || "Administrador do Condomínio", 14, y);

    // Rodapé
    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184);
    doc.text("CondoManager AI • Participação de Sinistro Registada no Módulo Jurídico e de Seguros", 105, 285, { align: "center" });

    if (devolverDoc) return doc;
    const blob = doc.output("blob");
    downloadBlob(blob, "participacao_sinistro_peritagem_fotos.pdf");
    return true;
  } catch (err) {
    console.error("Erro ao gerar Participação de Sinistro PDF:", err);
    if (typeof alert !== "undefined") alert("Ocorreu um erro ao gerar o documento de sinistro.");
    return false;
  }
}

/**
 * Declaração de Representação / Minuta de Procuração para Assembleia Geral,
 * nos termos dos Artigos 1431.º e 1432.º do Código Civil e Decreto-Lei
 * n.º 268/94 (redação da Lei n.º 8/2022). Documento intencionalmente em
 * branco (linhas para preenchimento manual) — não recebe dados de nenhuma
 * reunião específica, para poder ser descarregado e usado por qualquer
 * condómino antes mesmo de a convocatória estar finalizada.
 */
export function gerarDeclaracaoRepresentacaoPDF(devolverDoc?: boolean) {
  try {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    doc.setLanguage("pt");
    const CINZA_LINHA = "____________________________________________";

    let y = addPdfHeaderWithLogo(doc);

    // Banner Principal
    doc.setFillColor(15, 23, 42); // Dark Slate #0F172A
    doc.rect(14, y, 182, 11, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.text("DECLARAÇÃO DE REPRESENTAÇÃO / MINUTA DE PROCURAÇÃO", 105, y + 7, { align: "center" });
    y += 15;

    doc.setTextColor(71, 85, 105);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.text(
      "(Nos termos dos Artigos 1431.º e 1432.º do Código Civil e Decreto-Lei n.º 268/94, com a redação da Lei n.º 8/2022)",
      105,
      y,
      { align: "center" }
    );
    y += 10;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text(`CONDOMÍNIO: ${CINZA_LINHA}`, 14, y);
    y += 10;

    // Caixa 1: Identificação da Assembleia
    doc.setFillColor(15, 23, 42);
    doc.roundedRect(14, y, 182, 6, 1, 1, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("IDENTIFICAÇÃO DA ASSEMBLEIA GERAL DE CONDÓMINOS", 18, y + 4.2);
    y += 9;

    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(186, 230, 253); // Sky-200
    doc.roundedRect(14, y, 182, 28, 2, 2, "FD");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    doc.text(`• Condomínio: ${"_".repeat(38)} (NIF: ${"_".repeat(14)})`, 18, y + 6);
    doc.text(`• Reunião: Assembleia Geral de Condóminos`, 18, y + 12);
    doc.text(`• Data e Hora: ___ / ___ / 2026, com início às ___ : ___ horas`, 18, y + 18);
    doc.text(`• Local: ${"_".repeat(52)}`, 18, y + 24);
    y += 34;

    // Caixa 2: Identificação do Outorgante
    doc.setFillColor(15, 23, 42);
    doc.roundedRect(14, y, 182, 6, 1, 1, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("IDENTIFICAÇÃO DO(A) CONDÓMINO(A) OUTORGANTE (MANDANTE)", 18, y + 4.2);
    y += 9;

    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(186, 230, 253);
    doc.roundedRect(14, y, 182, 16, 2, 2, "FD");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    doc.text(`Nome: ${"_".repeat(58)}`, 18, y + 6);
    doc.text(`NIF: ${"_".repeat(20)}    Fração: ${"_".repeat(10)}`, 18, y + 12);
    y += 22;

    // Título de mandato — cor harmonizada com a caixa 3 (Slate-800)
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(30, 41, 59); // Slate-800, igual à caixa 3
    doc.text("CONFIRO PELO PRESENTE MANDATO PLENOS PODERES DE REPRESENTAÇÃO A:", 14, y);
    y += 7;

    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(186, 230, 253);
    doc.roundedRect(14, y, 182, 16, 2, 2, "FD");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    doc.text(`Nome do(a) Procurador(a) / Mandatário(a): ${"_".repeat(34)}`, 18, y + 6);
    doc.text(`NIF: ${"_".repeat(20)}`, 18, y + 12);
    y += 22;

    // Caixa 3: Âmbito dos Poderes
    doc.setFillColor(15, 23, 42);
    doc.roundedRect(14, y, 182, 6, 1, 1, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("ÂMBITO DOS PODERES E VOTAÇÃO DE DELIBERAÇÕES", 18, y + 4.2);
    y += 9;

    doc.setFillColor(240, 249, 255); // Sky-50
    doc.setDrawColor(186, 230, 253); // Sky-200
    doc.roundedRect(14, y, 182, 24, 2, 2, "FD");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    doc.setDrawColor(100, 116, 139);
    // Checkbox desenhado como retângulo (o glifo Unicode "☐" não é
    // suportado pela fonte base do jsPDF e renderiza mal)
    const caixaVotacao = (texto: string, yLinha: number) => {
      doc.rect(18, yLinha - 2.8, 2.8, 2.8, "S");
      doc.text(texto, 23, yLinha);
    };
    caixaVotacao("Participar e discutir os pontos da Ordem de Trabalhos da Assembleia Geral;", y + 6);
    caixaVotacao("Votar, em nome do outorgante, as deliberações submetidas à Assembleia Geral;", y + 13);
    caixaVotacao("Assinar a Folha de Presenças em representação do outorgante.", y + 20);
    y += 32;

    // Caixa 4: Observações / Sentido de Voto — quem se faz representar por
    // não poder comparecer pode ainda assim deixar por escrito a sua
    // opinião ou instruções de voto sobre pontos específicos da Ordem do
    // Dia, para o procurador (ou a Mesa) ter em conta.
    doc.setFillColor(15, 23, 42);
    doc.roundedRect(14, y, 182, 6, 1, 1, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("OBSERVAÇÕES / SENTIDO DE VOTO RECOMENDADO (opcional)", 18, y + 4.2);
    y += 9;

    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(186, 230, 253);
    doc.roundedRect(14, y, 182, 16, 2, 2, "FD");
    doc.setFont("helvetica", "italic");
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text("Pode registar aqui a sua opinião ou instruções de voto em pontos específicos da Ordem do Dia, mesmo fazendo-se representar:", 18, y + 5);
    doc.setDrawColor(203, 213, 225);
    doc.line(18, y + 10, 192, y + 10);
    doc.line(18, y + 14.5, 192, y + 14.5);
    y += 22;

    // Instruções de Entrega
    doc.setFont("helvetica", "italic");
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    const instrucoes = doc.splitTextToSize(
      "A presente procuração deve ser entregue à Mesa da Assembleia (ou à Administração do Condomínio) antes do início dos trabalhos, devidamente assinada pelo condómino outorgante.",
      182
    );
    doc.text(instrucoes, 14, y);
    y += instrucoes.length * 4 + 8;

    // Local e Data / Assinatura
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`Local e Data: ${"_".repeat(28)}, ____ de ${"_".repeat(16)} de 2026`, 14, y);
    y += 14;

    doc.line(14, y, 110, y);
    y += 4;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text("Assinatura do(a) Condómino(a) Outorgante (conforme Cartão de Cidadão ou Chave Móvel Digital)", 14, y);

    // Rodapé
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184);
    doc.text("CondoManager AI • Minuta de Procuração / Declaração de Representação", 105, 285, { align: "center" });

    if (devolverDoc) return doc;
    const blob = doc.output("blob");
    downloadBlob(blob, "Declaracao_Representacao_Procuracao.pdf");
    return true;
  } catch (err) {
    console.error("Erro ao gerar Declaração de Representação PDF:", err);
    if (typeof alert !== "undefined") alert("Ocorreu um erro ao gerar a Declaração de Representação.");
    return false;
  }
}

/**
 * Termo de Acordo de Pagamento em Prestações — confissão de dívida e
 * calendário de pagamento, com cláusula resolutiva expressa (o
 * incumprimento de uma prestação vence de imediato todas as restantes).
 */
export function gerarTermoAcordoPagamentoPDF(params: {
  predioNome: string;
  predioNif: string;
  condominoNome: string;
  condominoNif: string;
  fracaoNome: string;
  valorTotalDivida: number;
  numeroPrestacoes: number;
  valorPrestacao: number;
  dataPrimeiraPrestacao: string;
  ibanPagamento: string;
  administradorNome?: string;
}, devolverDoc?: boolean) {
  try {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    doc.setLanguage("pt");
    let y = addPdfHeaderWithLogo(doc, params.predioNome);

    doc.setFillColor(15, 23, 42);
    doc.rect(14, y, 182, 11, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.text("TERMO DE ACORDO DE PAGAMENTO EM PRESTAÇÕES", 105, y + 7, { align: "center" });
    y += 18;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    const intro = doc.splitTextToSize(
      `Entre o Condomínio do Edifício ${params.predioNome} (NIF: ${params.predioNif}), adiante designado "Primeiro Outorgante", e ${params.condominoNome} (NIF: ${params.condominoNif}), proprietário(a) da fração autónoma "${params.fracaoNome}", adiante designado(a) "Segundo Outorgante", é celebrado o presente Termo de Acordo de Pagamento em Prestações, nos termos e com as cláusulas seguintes.`,
      182
    );
    doc.text(intro, 14, y);
    y += intro.length * 4.5 + 8;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("1.ª — CONFISSÃO DE DÍVIDA", 14, y);
    y += 6;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    const confissao = doc.splitTextToSize(
      `O Segundo Outorgante confessa, de forma livre e esclarecida, ser devedor ao Primeiro Outorgante da quantia global de ${params.valorTotalDivida.toFixed(2)} €, respeitante a quotas de condomínio e demais encargos em atraso, apurada até à data da assinatura do presente termo.`,
      182
    );
    doc.text(confissao, 14, y);
    y += confissao.length * 4.5 + 8;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("2.ª — CALENDÁRIO DE PAGAMENTO", 14, y);
    y += 6;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    const calendarioTexto = doc.splitTextToSize(
      `A dívida referida na Cláusula 1.ª será liquidada em ${params.numeroPrestacoes} prestações mensais, iguais e sucessivas, no valor de ${params.valorPrestacao.toFixed(2)} € cada, vencendo-se a primeira em ${formatDatePT(params.dataPrimeiraPrestacao)} e as seguintes em igual dia dos meses subsequentes, mediante transferência bancária para o IBAN ${params.ibanPagamento}.`,
      182
    );
    doc.text(calendarioTexto, 14, y);
    y += calendarioTexto.length * 4.5 + 8;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("3.ª — CLÁUSULA RESOLUTIVA EXPRESSA", 14, y);
    y += 6;
    doc.setFillColor(254, 242, 242);
    doc.setDrawColor(252, 165, 165);
    const clausulaTexto = doc.splitTextToSize(
      "O incumprimento de uma única prestação, no montante ou na data fixados, implica o vencimento imediato de todas as demais prestações ainda não liquidadas, tornando-se a totalidade da dívida remanescente exigível de imediato, ficando o Primeiro Outorgante desde já autorizado a recorrer diretamente à via judicial executiva competente, sem necessidade de nova interpelação.",
      174
    );
    const clausulaH = clausulaTexto.length * 4.2 + 8;
    doc.roundedRect(14, y, 182, clausulaH, 2, 2, "FD");
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(127, 29, 29);
    doc.text(clausulaTexto, 18, y + 6);
    y += clausulaH + 10;

    doc.setTextColor(30, 41, 59);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.text(`Local e Data: ${"_".repeat(28)}, ____ de ${"_".repeat(16)} de 2026`, 14, y);
    y += 20;

    doc.setDrawColor(160, 172, 190);
    doc.line(20, y, 90, y);
    doc.line(115, y, 185, y);
    y += 4;
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text("O Primeiro Outorgante (Administração)", 20, y);
    doc.text(`O Segundo Outorgante (${params.condominoNome})`, 115, y);

    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184);
    doc.text("CondoManager AI • Termo de Acordo de Pagamento em Prestações", 105, 285, { align: "center" });

    if (devolverDoc) return doc;
    const blob = doc.output("blob");
    downloadBlob(blob, `Termo_Acordo_Pagamento_${params.fracaoNome.replace(/\s+/g, "_")}.pdf`);
    return true;
  } catch (err) {
    console.error("Erro ao gerar Termo de Acordo de Pagamento PDF:", err);
    if (typeof alert !== "undefined") alert("Ocorreu um erro ao gerar o Termo de Acordo de Pagamento.");
    return false;
  }
}

/**
 * Carta de Rescisão de Contrato com Fornecedor — comunica formalmente a
 * cessação de um contrato de prestação de serviços, com motivo e data de
 * efeito. Gerada e enviada por email a partir de Fornecedores → Contratos
 * (ver api/pdf.js, tipo "rescisao-contrato-fornecedor"), que devolve
 * confirmação real de envio (comprovativo) em vez de um botão que só finge
 * enviar.
 */
export function gerarCartaRescisaoContratoPDF(params: {
  predioNome: string;
  predioNif: string;
  fornecedorNome: string;
  fornecedorNif?: string;
  servico: string;
  dataInicio?: string;
  dataFimContratual?: string;
  motivo: string;
  dataEfeito: string;
  administradorNome?: string;
  assinaturaAdminBase64?: string;
}, devolverDoc?: boolean) {
  try {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    doc.setLanguage("pt");
    let y = addPdfHeaderWithLogo(doc, params.predioNome);

    doc.setFillColor(15, 23, 42);
    doc.rect(14, y, 182, 11, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.text("CARTA DE RESCISÃO DE CONTRATO DE PRESTAÇÃO DE SERVIÇOS", 105, y + 7, { align: "center" });
    y += 18;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    doc.text(`Exmo(a). Senhor(a),`, 14, y);
    y += 6;
    doc.text(`${params.fornecedorNome}${params.fornecedorNif ? ` (NIF: ${params.fornecedorNif})` : ""}`, 14, y);
    y += 10;

    const intro = doc.splitTextToSize(
      `Vimos, pelo presente meio, comunicar a rescisão do contrato de prestação de serviços de "${params.servico}", celebrado com o Condomínio do Edifício ${params.predioNome} (NIF: ${params.predioNif})${params.dataInicio ? ` em ${formatDatePT(params.dataInicio)}` : ""}${params.dataFimContratual ? `, com termo inicialmente previsto para ${formatDatePT(params.dataFimContratual)}` : ""}.`,
      182
    );
    doc.text(intro, 14, y);
    y += intro.length * 4.5 + 8;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("MOTIVO DA RESCISÃO", 14, y);
    y += 6;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    const motivoTexto = doc.splitTextToSize(params.motivo, 182);
    doc.text(motivoTexto, 14, y);
    y += motivoTexto.length * 4.5 + 8;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("DATA DE EFEITO", 14, y);
    y += 6;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.text(
      `A rescisão produz efeitos a partir de ${formatDatePT(params.dataEfeito)}, data a partir da qual cessam todas as obrigações contratuais entre as partes, sem prejuízo de valores eventualmente em dívida à data da cessação, que se mantêm exigíveis.`,
      14,
      y,
      { maxWidth: 182 }
    );
    y += 18;

    const despedida = doc.splitTextToSize(
      "Agradecemos os serviços prestados e apresentamos os nossos melhores cumprimentos.",
      182
    );
    doc.text(despedida, 14, y);
    y += despedida.length * 4.5 + 14;

    doc.setTextColor(30, 41, 59);
    doc.text(`Local e Data: ${"_".repeat(28)}, ____ de ${"_".repeat(16)} de 2026`, 14, y);
    y += 16;

    doc.setDrawColor(160, 172, 190);
    // Assinatura digital real quando fornecida — mesmo padrão já usado em
    // recibos/notas de cobrança/correspondência/convocatórias.
    let assinaturaRescisaoDesenhada = false;
    if (params.assinaturaAdminBase64 && params.assinaturaAdminBase64.startsWith("data:image")) {
      try {
        doc.addImage(params.assinaturaAdminBase64, "PNG", 20, y - 9, 45, 11);
        assinaturaRescisaoDesenhada = true;
      } catch (e) {
        console.warn("Não foi possível incluir a assinatura digital na carta de rescisão:", e);
      }
    }
    if (!assinaturaRescisaoDesenhada) {
      doc.line(20, y, 120, y);
    }
    y += 4;
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`A Administração do Condomínio${params.administradorNome ? ` (${params.administradorNome})` : ""}`, 20, y);

    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184);
    doc.text("CondoManager AI • Carta de Rescisão de Contrato de Prestação de Serviços", 105, 285, { align: "center" });

    if (devolverDoc) return doc;
    const blob = doc.output("blob");
    downloadBlob(blob, `Carta_Rescisao_Contrato_${params.fornecedorNome.replace(/\s+/g, "_")}.pdf`);
    return true;
  } catch (err) {
    console.error("Erro ao gerar Carta de Rescisão de Contrato PDF:", err);
    if (typeof alert !== "undefined") alert("Ocorreu um erro ao gerar a Carta de Rescisão.");
    return false;
  }
}

/**
 * Notificação de Cessação de Obras / Violação do Regulamento Interno
 * (Art.º 1422.º do Código Civil).
 */
export function gerarNotificacaoObrasIrregularesPDF(params: {
  predioNome: string;
  predioNif: string;
  condominoNome: string;
  fracaoNome: string;
  descricaoInfracao: string;
  administradorNome?: string;
}, devolverDoc?: boolean) {
  try {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    doc.setLanguage("pt");
    let y = addPdfHeaderWithLogo(doc, params.predioNome);

    doc.setFillColor(15, 23, 42);
    doc.rect(14, y, 182, 11, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.text("NOTIFICAÇÃO DE CESSAÇÃO DE OBRAS / VIOLAÇÃO DO REGULAMENTO", 105, y + 7, { align: "center" });
    y += 15;

    doc.setTextColor(71, 85, 105);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.text("(Artigo 1422.º do Código Civil e Regulamento Interno do Condomínio)", 105, y, { align: "center" });
    y += 10;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    doc.text(`Exmo.(a) Sr.(a) ${params.condominoNome},`, 14, y);
    y += 8;

    const corpo = doc.splitTextToSize(
      `A Administração do Condomínio do Edifício ${params.predioNome} (NIF: ${params.predioNif}) vem por este meio notificar V. Exa. para cessar de imediato os trabalhos / comportamentos não autorizados que estão a decorrer na fração "${params.fracaoNome}", por manifesta infração ao Regulamento Interno do Condomínio e ao regime da Propriedade Horizontal.`,
      182
    );
    doc.text(corpo, 14, y);
    y += corpo.length * 4.5 + 8;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("INCUMPRIMENTO DETETADO:", 14, y);
    y += 6;
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    const infracaoLines = doc.splitTextToSize(params.descricaoInfracao || "(descrição não fornecida)", 174);
    const infracaoH = infracaoLines.length * 4.2 + 8;
    doc.roundedRect(14, y, 182, infracaoH, 2, 2, "FD");
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    doc.text(infracaoLines, 18, y + 6);
    y += infracaoH + 10;

    const aviso = doc.splitTextToSize(
      "Solicitamos a reposição imediata da normalidade no prazo de 48 (quarenta e oito) horas, sob pena de acionamento das entidades policiais, camarárias e judiciais competentes, sem prejuízo do direito de indemnização por eventuais danos causados às partes comuns ou a terceiros.",
      182
    );
    doc.text(aviso, 14, y);
    y += aviso.length * 4.5 + 14;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.text("A Administração do Condomínio:", 105, y, { align: "center" });
    y += 12;
    doc.line(65, y, 145, y);
    y += 4;
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(params.administradorNome || "José Carlos Guerra", 105, y, { align: "center" });

    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184);
    doc.text("CondoManager AI • Notificação de Cessação de Obras / Violação do Regulamento", 105, 285, { align: "center" });

    if (devolverDoc) return doc;
    const blob = doc.output("blob");
    downloadBlob(blob, `Notificacao_Obras_Irregulares_${params.fracaoNome.replace(/\s+/g, "_")}.pdf`);
    return true;
  } catch (err) {
    console.error("Erro ao gerar Notificação de Obras Irregulares PDF:", err);
    if (typeof alert !== "undefined") alert("Ocorreu um erro ao gerar a Notificação de Obras Irregulares.");
    return false;
  }
}

/**
 * Geração Automática da Referência BR23E para Conciliação Bancária
 * Regra: Gerada de forma unívoca a partir da fração/condómino, não editável pelo utilizador,
 * destinada exclusivamente ao Perfil Bancário do Condómino / Perfil da Fração.
 */
export function gerarReferenciaBR23E(fracaoNome?: string, idFracao?: string): string {
  if (!fracaoNome && !idFracao) return "BR23E-FR-01";
  const base = (fracaoNome || idFracao || "FR")
    .toString()
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // Remove acentos
    .replace(/[^A-Z0-9]/g, ""); // Apenas letras e números
    
  return `BR23E-FR-${base || "01"}`;
}

/**
 * Referência individual da fração para a Quota Extraordinária — distinta da
 * referência da Quota Ordinária (gerarReferenciaBR23E), porque não é a
 * mesma referência que serve para ambas: o condómino usa esta noutro
 * descritivo de transferência especificamente para a quota extra em vigor.
 * Só faz sentido mostrar/usar enquanto houver mensalidades extraordinárias
 * pendentes dessa fração — fica inativa assim que a última for confirmada.
 */
export function gerarReferenciaBR23EExtra(fracaoNome?: string, idFracao?: string): string {
  if (!fracaoNome && !idFracao) return "BR23E-EXT-01";
  const base = (fracaoNome || idFracao || "FR")
    .toString()
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // Remove acentos
    .replace(/[^A-Z0-9]/g, ""); // Apenas letras e números

  return `BR23E-EXT-${base || "01"}`;
}

/**
 * Ordena uma lista de frações por ordem alfabética/natural do nome da
 * fração (A, B, C... ou 1, 2, 10... conforme o edifício) — usado sempre
 * que se carrega/atualiza a lista de frações no estado principal da app,
 * para que todas as tabelas e grelhas em toda a plataforma (que mapeiam
 * diretamente essa lista) saiam já ordenadas, sem cada ecrã ter de
 * reordenar por si.
 */
export function ordenarFracoesPorNome<T extends { fracao_nome?: string }>(lista: T[]): T[] {
  return [...lista].sort((a, b) =>
    (a.fracao_nome || "").localeCompare(b.fracao_nome || "", "pt", { numeric: true, sensitivity: "base" })
  );
}

export * from './utils/registerServiceWorker';
export * from './utils/requestPermission';
export * from './utils/subscribeUser';
export * from './utils/loadUserPreferences';
export * from './utils/saveUserPreferences';
export * from './utils/acessibilidadePreferencias';
export * from './utils/transcreverAudio';
export * from './utils/sendNotification';



