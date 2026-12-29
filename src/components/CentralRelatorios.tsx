interface CentralRelatoriosProps {
  onSelectSection: (section: string) => void;
}

interface RelatorioCard {
  section: string;
  titulo: string;
  descricao: string;
  icon: string;
  cor: "emerald" | "indigo" | "amber" | "sky" | "teal";
}

// Classes completas e literais (não geradas por interpolação) para o Tailwind
// JIT conseguir detetá-las no código-fonte.
const CORES: Record<RelatorioCard["cor"], { icone: string; anel: string; texto: string }> = {
  emerald: {
    icone: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    anel: "hover:border-emerald-400 dark:hover:border-emerald-600",
    texto: "text-emerald-700 dark:text-emerald-400"
  },
  indigo: {
    icone: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400",
    anel: "hover:border-indigo-400 dark:hover:border-indigo-600",
    texto: "text-indigo-700 dark:text-indigo-400"
  },
  amber: {
    icone: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
    anel: "hover:border-amber-400 dark:hover:border-amber-600",
    texto: "text-amber-700 dark:text-amber-400"
  },
  sky: {
    icone: "bg-sky-500/10 text-sky-600 dark:text-sky-400",
    anel: "hover:border-sky-400 dark:hover:border-sky-600",
    texto: "text-sky-700 dark:text-sky-400"
  },
  teal: {
    icone: "bg-teal-500/10 text-teal-600 dark:text-teal-400",
    anel: "hover:border-teal-400 dark:hover:border-teal-600",
    texto: "text-teal-700 dark:text-teal-400"
  }
};

const RELATORIOS: RelatorioCard[] = [
  {
    section: "relatorios_automaticos",
    titulo: "Relatório Financeiro (Prestação de Contas)",
    descricao: "Receitas e despesas por categoria e fornecedor, quotas de condóminos pendentes por fração e dívidas a fornecedores — o relatório oficial completo, discriminado por conta bancária, pronto a assinar e exportar em PDF.",
    icon: "fa-file-invoice-dollar",
    cor: "emerald"
  },
  {
    section: "quotas_orcamento",
    titulo: "Previsão de Orçamento",
    descricao: "Gera a previsão de orçamento do próximo exercício — receita prevista, despesas fixas, Fundo de Maneio e Fundo Comum de Reserva — pronta para levar e aprovar em assembleia.",
    icon: "fa-chart-line",
    cor: "indigo"
  },
  {
    section: "financeiro_relatorios",
    titulo: "Relatório de Dívidas por Condómino",
    descricao: "Lista todas as frações com quotas em atraso, discriminadas por tipo — ordinária, extraordinária ou outras situações (acertos de valor, dívida avulsa, etc.).",
    icon: "fa-users",
    cor: "amber"
  },
  {
    section: "financeiro_extratos",
    titulo: "Extrato de Dívidas e Saldo",
    descricao: "Extrato de movimentos e saldo por fração — o que cada condómino pagou e o que ainda deve, mês a mês.",
    icon: "fa-wallet",
    cor: "sky"
  },
  {
    section: "financeiro_mapa_pagamentos",
    titulo: "Mapa de Pagamentos",
    descricao: "Grelha com todas as frações e todos os meses do ano, Quotas Ordinárias e Extraordinárias em separado, a verde quando pago e a vermelho quando por pagar.",
    icon: "fa-table-cells",
    cor: "teal"
  }
];

export function CentralRelatorios({ onSelectSection }: CentralRelatoriosProps) {
  return (
    <div className="space-y-5 animate-fadeIn">
      <div className="bg-white dark:bg-[#0f172a] p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <h2 className="text-base font-black text-slate-800 dark:text-white flex items-center gap-2.5">
          <span className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center text-sm">
            <i className="fa-solid fa-chart-pie"></i>
          </span>
          <span>Relatórios Financeiros</span>
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
          Todos os relatórios e consultas financeiras do condomínio, num só sítio. Clica num cartão para abrir.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {RELATORIOS.map(r => {
          const cor = CORES[r.cor];
          return (
            <button
              key={r.section}
              type="button"
              onClick={() => onSelectSection(r.section)}
              className={`text-left bg-white dark:bg-[#0f172a] p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm transition-all cursor-pointer hover:shadow-md hover:-translate-y-0.5 ${cor.anel} flex flex-col gap-3`}
            >
              <span className={`w-11 h-11 rounded-xl flex items-center justify-center text-lg shrink-0 ${cor.icone}`}>
                <i className={`fa-solid ${r.icon}`}></i>
              </span>
              <div className="space-y-1">
                <h3 className="text-sm font-black text-slate-800 dark:text-white leading-snug">{r.titulo}</h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">{r.descricao}</p>
              </div>
              <span className={`text-[11px] font-bold mt-auto flex items-center gap-1 ${cor.texto}`}>
                Abrir <i className="fa-solid fa-arrow-right text-[10px]"></i>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
