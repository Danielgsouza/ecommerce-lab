# ADR 0001: Começar com monólito modular

**Status:** aceito

## Contexto

O objetivo é aprender sistemas distribuídos com um e-commerce. Começar direto com
microserviços traria o custo operacional (vários bancos, broker, rede, deploy) antes de
existir regra de negócio, e o risco de errar as fronteiras dos serviços cedo, quando
corrigir é caro.

## Decisão

Um único processo NestJS e um único Postgres, divididos em módulos com fronteiras rígidas:

- cada módulo é dono do seu schema;
- comunicação só pela API pública (`index.ts`) de cada módulo;
- nenhuma FK entre schemas de módulos diferentes.

## Consequências

- ✅ Criar pedido + reservar estoque cabe numa transação ACID: consistência de graça.
- ✅ Deploy, debug e testes simples.
- ⚠️ Tudo escala junto; uma falha derruba tudo.
- 🔜 Na fase 4, separar um módulo significa trocar a transação compartilhada por saga + outbox.
  Esse custo é proposital: é o que queremos aprender.
