/**
 * Função serverless da Vercel para toda a API (/api/* via rewrites do
 * vercel.json). O @vercel/node compila este TypeScript e aceita o app
 * Express como handler padrão. Sem `listen` aqui — quem escuta porta é
 * só o server.ts em dev local/Docker.
 */
import app from "../backend/app.js";

export default app;
