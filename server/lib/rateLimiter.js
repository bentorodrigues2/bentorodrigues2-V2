// Limite de pedidos (rate limiting) em memória, por instância da função
// serverless — mesmo âmbito/limitação da cache de sessão em api/data.js:
// não sobrevive a um arranque a frio nem é partilhado entre instâncias
// paralelas, mas sem precisar de infraestrutura extra (Redis, etc.) já
// trava abuso sustentado — um script em loop, um bug no cliente, ou uma
// conta comprometida a tentar esgotar a quota de chamadas à IA — dentro da
// mesma instância quente, que é o padrão real de tráfego nesta app.
const janelasPorChave = new Map();

function limiteExcedido(chave, limite, janelaMs) {
  const agora = Date.now();
  const janela = janelasPorChave.get(chave);
  if (!janela || agora - janela.inicio >= janelaMs) {
    janelasPorChave.set(chave, { inicio: agora, contagem: 1 });
    if (janelasPorChave.size > 500) {
      for (const [k, v] of janelasPorChave) {
        if (agora - v.inicio >= janelaMs) janelasPorChave.delete(k);
      }
    }
    return false;
  }
  janela.contagem += 1;
  return janela.contagem > limite;
}

/**
 * Aplica um limite de pedidos a uma chave (normalmente o email do
 * utilizador autenticado, prefixado com o nome do endpoint). Se o limite
 * for excedido, já responde 429 e devolve false — o chamador deve então
 * fazer `return` de imediato, exatamente como com exigirSessaoValida.
 */
export function aplicarLimiteTaxa(req, res, { chave, limite, janelaMs, mensagem }) {
  if (limiteExcedido(chave, limite, janelaMs)) {
    res.status(429).json({
      error: mensagem || "Demasiados pedidos em pouco tempo. Aguarde um momento e tente novamente."
    });
    return false;
  }
  return true;
}
