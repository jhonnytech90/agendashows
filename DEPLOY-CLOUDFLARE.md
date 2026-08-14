# Deploy gratuito: Cloudflare Workers + D1

O arquivo `README.md` original descreve o Railway e está obsoleto. Use este guia.

O projeto foi migrado de Railway/SQLite local para **Cloudflare Workers + D1**. O código pode ficar no GitHub; o site, a API e o banco são publicados no plano gratuito do Cloudflare.

## Mudanças feitas

- A importação do Google Agenda roda no início de cada hora (`0 * * * *`), mesmo sem usuários logados.
- O painel Master possui o campo para o link iCal de cada agenda.
- O link iCal não é enviado ao navegador dos músicos; somente os shows importados são exibidos.
- Logo passou a ser URL de imagem; arquivos locais não são persistentes em hospedagem serverless gratuita.
- Notificações em tempo real (SSE) foram desativadas. A agenda continua atualizando normalmente a cada hora.

## Publicar

Pré-requisito: contas gratuitas no GitHub e Cloudflare, Node.js 20+.

1. Envie esta pasta para um repositório GitHub.
2. No terminal, rode:

```bash
npm install
npx wrangler login
npm run db:create
```

3. Copie o `database_id` retornado para `wrangler.toml`.
4. Crie as tabelas:

```bash
npm run db:migrate
```

5. Defina os segredos:

```bash
npx wrangler secret put JWT_SECRET
npx wrangler secret put MASTER_PASSWORD
```

6. Publique:

```bash
npm run deploy
```

No primeiro acesso em `/admin/login`, use `master` e a senha definida em `MASTER_PASSWORD`.

## Google Agenda

No Google Calendar, abra **Configurações > Integrar agenda > Endereço secreto no formato iCal**. No painel Master, edite a agenda e cole o link no campo **Link privado iCal**.

Formato recomendado para o evento:

| Campo | Valor |
| --- | --- |
| Título | `SÃO PAULO/SP` |
| Local | nome da casa/local |
| Descrição | `TIPO: CONFIRMADO`; opcional: `PASSAGEM DE SOM: 17:00` |

Shows manuais não são alterados. Eventos importados que forem removidos do Google Calendar são removidos na próxima sincronização.

GitHub Pages sozinho hospeda arquivos estáticos. Ele não oferece API/banco para o painel salvar links, usuários e shows; por isso o GitHub fica como repositório e o Cloudflare fornece essa camada gratuita.
