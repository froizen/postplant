# Postplant — stats pós-jogo para Valorant

Janelinha sempre no topo que mostra suas estatísticas de competitiva comparadas com **jogadores da mesma função e do mesmo elo**, e diz o que melhorar.

## Instalar

Baixe o `Postplant-Setup-x.y.z.exe` da [última release](https://github.com/froizen/postplant/releases/latest) e rode. Instala sem pedir administrador. O instalador não é assinado, então o Windows pode mostrar "O Windows protegeu o computador": clique em *Mais informações* → *Executar assim mesmo*.

O app se atualiza sozinho: ao abrir e a cada 6 h ele procura uma release nova no GitHub, baixa em segundo plano e instala quando você fecha o app (ou na hora, pelo menu da bandeja).

## Publicar uma versão nova

```
npm run release
```

Roda os testes, sobe a versão (0.1.0 → 0.1.1), cria a tag `v0.1.1` e envia. O GitHub Actions (`.github/workflows/release.yml`) gera o instalador e publica a release; os apps instalados pegam a atualização sozinhos. Pra gerar o instalador só no seu PC, sem publicar: `npm run dist` (sai em `dist/`).

## Rodar pelo código (Windows)

1. Instale o [Node.js](https://nodejs.org) (versão LTS).
2. Na primeira vez o app abre nas configurações (⚙): preencha seu Riot ID (`Nome#TAG`) e a chave da API (grátis em https://api.henrikdev.xyz/dashboard/, tipo Standard). O ⚙ também troca o atalho e liga/desliga a detecção do fim da partida. Trocar de conta guarda o histórico anterior em `history.old.json`.
3. Num terminal nesta pasta:
   ```
   npm install
   npm start
   ```

A janela abre direto nas estatísticas e só some com **F8** (mostra/esconde) ou **–**. No Valorant, use **Janela sem bordas** (em tela cheia exclusiva nada aparece por cima).

Seus dados (configurações com a chave, histórico, meta, lineups) ficam em `%APPDATA%\Postplant`. Na primeira vez, o app copia pra lá o que estava em `config.json` e `data/` na pasta do projeto (os originais continuam onde estavam).

O app fica na **bandeja** (perto do relógio): clique no ícone pra mostrar/esconder; o botão direito tem *Atualizar estatísticas*, *Configurações*, *Iniciar com o Windows* (abre escondido no login) e *Sair*.

**Painel completo:** o botão **⤢** (ou *Abrir painel completo* na bandeja) abre uma janela normal, que dá pra maximizar, com as mesmas abas num layout de tela cheia: menu na lateral, tabelas e gráficos lado a lado. Pra olhar com calma depois de jogar. Abre com os dados que a janelinha já buscou, sem gastar chamada da API.

Testar sem jogar: `npm run demo` (simula uma partida; ao terminar, a aba *Última partida* abre sozinha).

## O que aparece

- **Geral:** sua média nas últimas 10 competitivas contra jogadores da mesma função e elo (até 2 divisões acima ou abaixo) que estavam nessas partidas. Coluna *Melhor que* = em quantos % desses jogadores você foi melhor. Até 3 dicas do que melhorar e seus pontos fortes. No fim, *O que o próximo elo faz diferente*: suas partidas na função principal contra a mesma função na sua divisão (ex.: Platina 1-3) e na de cima (Diamante 1-3), com até 3 pontos onde você está mais longe do próximo elo (só com 8+ jogadores do próximo elo guardados).
- **Última:** a mesma comparação pra última partida, mais sua posição entre os 10 do lobby.
- **Evolução:** gráfico das últimas 20 partidas (ACS, HS%, KAST%, K/D, ADR, first deaths) com a média da sua função e elo tracejada; diz se as últimas 5 melhoraram ou pioraram em relação às anteriores (mudança menor que 10% = estável). Os números marcam o maior, o menor e o último valor; passe o mouse em qualquer ponto pra ver o valor exato e a partida.
- **Rank:** saldo de RR do dia de jogatina (vira às 6 h: madrugada conta no dia anterior), partidas do dia com o RR de cada uma, dias anteriores e gráfico do RR. Guarda o RR em `rr.json` (a API só devolve as últimas 20).
- **Mapas:** vitórias, ACS, K/D e HS% por mapa e por agente, com o melhor e o pior (só com 3+ partidas); ataque x defesa, pós-plant e retake por mapa; e o melhor agente em cada mapa.
- **Mortes:** suas mortes desenhadas no minimapa de cada mapa, com filtro de ataque/defesa. Passe o mouse num ponto pra ver de onde veio o tiro, a região, o tempo no round e a arma. Lista as regiões onde você mais morre e avisa se uma região concentra 25%+ das mortes num lado, ou se 35%+ das mortes são nos primeiros 20 s (só com 2+ partidas no mapa). Minimapas e nomes de regiões vêm de valorant-api.com (cópia em `maps-cache.json`).
- **Duelos:** em todas as partidas guardadas, contra a mesma função e elo: duelos de abertura vencidos (primeiro abate do round), % de rounds em que você está na abertura, trade kills, clutch 1v1 e 1v2+ (você foi o último vivo do time; conta pros dois times) e multikills (2K, 3K, 4K+ACE). Dicas quando você perde aberturas, entra primeiro demais sem ser duelista, troca pouco ou perde clutches (só com amostra mínima).
- **Economia:** em todas as partidas guardadas, contra a mesma função e elo. Cada round é eco (menos de 1500 em equipamento), meia (até 3300) ou completa (3300+); pistols (rounds 1 e 13) ficam à parte. Mostra quanto você compra fora do time, abates por round em cada tipo de compra, dano por round com compra completa, pistols, anti-ecos e forces vencidos pelo seu time, como você distribui as compras e seu rendimento por arma. Dicas quando você compra fora de sincronia, rende pouco em compra completa ou meia, o time perde anti-ecos, ou uma das rifles (Vandal/Phantom) rende bem mais que a outra.
- **Jogador:** digite o Riot ID de alguém e veja a mesma análise do Geral, mais mapas e agentes, nas últimas 10 competitivas da pessoa (comparada com os lobbies dela). Gasta 2 chamadas da sua chave e guarda o resultado 5 min; nada da pessoa vai pro histórico. As buscas recentes ficam só no seu PC.
- **Meta:** escolha uma métrica pra treinar (HS%, ACS, KAST%, K/D, ADR, first deaths, mortes sem troca, trade kills) e um alvo. O app sugere a métrica em que você está mais abaixo da sua função e elo, com a média deles como alvo. Mostra o ponto de partida (10 partidas antes), a média desde o início, a última partida, quantas bateram o alvo, o gráfico e como treinar. A meta é batida quando a média das últimas 5 partidas chega no alvo. A aba *Última* mostra se a partida bateu a meta. Salva em `goal.json`.
- As partidas ficam em `history.json` (até 500). Dos outros jogadores só guarda função, agente, rank e números, sem nome nem ID.
- Métricas: ACS, K/D, ADR, HS%, KAST, first kills, first deaths, assistências, mortes sem troca (o assassino não morreu em até 5 s), habilidades por round.
- **Função conta:** cada partida é comparada com quem jogou a mesma função (duelista, iniciador, controlador, sentinela). Uma dica só aparece quando você está bem abaixo da referência, medido no quanto essa métrica costuma variar entre jogadores (desvio-padrão): 0,35 na média das partidas, 0,6 numa partida só, que oscila mais. Assim HS%, que varia muito de jogador pra jogador, não gera dica por qualquer diferença, e mortes sem troca, que varia pouco, não precisa de diferença enorme. Sem 8 jogadores pra comparar, não há dica. Algumas dicas só valem pra uma função (first kills pra duelista; assistências pra iniciador e controlador). Com menos de 8 jogadores pra comparar, o app afrouxa o critério (mesma função de qualquer elo, depois só o elo) e mostra contra quem comparou.
- Quando uma partida acaba, o app busca ela (a API leva alguns minutos; tenta a cada 30 s por até 10 min), mostra a janela e manda uma notificação do Windows com o resultado, o ACS, a meta (se tiver) e a dica principal. Clicar nela traz a janela pra frente. **↻** atualiza na hora.
- Teste da análise: `node postgame.test.js`.

## Detecção do fim da partida

O app lê, só leitura, a API local do Riot Client no seu PC pra saber quando a partida acaba. Ela **não é oficial**: um patch pode quebrar, e a Riot não garante que esse uso seja permitido. Com `"mode": "manual"` ele não toca no Riot Client (aí use o ↻). Com `"debug": true`, grava `detector.log` na pasta de dados.

## Limites

- Só competitiva no PC. Até 10 partidas (limite da API por chamada).
- A comparação usa só os jogadores das suas partidas: com poucas amostras por função, a média oscila.
- As dicas saem dos números; o app não vê o replay.
- Lista de agentes por função fixa em `postgame.js` (dez/2026): agente novo cai na comparação só por elo até ser adicionado.

## Lineups

Aba *Lineups*: escolha agente e mapa e use o **+** pra adicionar. Campos: título, local, lado, habilidade, posição, mira, lançamento, observações, fontes, print (Ctrl+V) e vídeo do YouTube/Shorts, que toca dentro do app (`?t=90` pra começar no ponto). **Buscar no YouTube** (no editor, ou ▶ num lineup sem vídeo) abre a pesquisa com agente, mapa, local e habilidade; copie o link do Short e cole no campo de vídeo. A rotação acompanha sozinha os mapas das suas últimas 20 partidas (mapa novo entra na lista); clique direito num mapa põe/tira da rotação na mão até a próxima mudança.
