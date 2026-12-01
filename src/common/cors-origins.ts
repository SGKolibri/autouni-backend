/** Origens do front em desenvolvimento (Vite e portas usadas antes). */
export const DEV_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:3001',
  'http://localhost:4200',
];

const list = (value: string | undefined) =>
  (value ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

/**
 * Origens aceitas pelo CORS da API.
 *
 * - Sem `FRONTEND_ORIGIN`: igual a antes, `ALLOWED_ORIGINS` (lista separada por
 *   vírgula) ou `*` se não houver.
 * - Com `FRONTEND_ORIGIN` (a URL do Vercel em produção): ela, somada a
 *   `ALLOWED_ORIGINS`, ou às origens de localhost se `ALLOWED_ORIGINS` não
 *   estiver definida, para o front local continuar falando com a API.
 */
export function corsOrigins(env: NodeJS.ProcessEnv): string[] | '*' {
  const frontend = list(env.FRONTEND_ORIGIN);
  const allowed = list(env.ALLOWED_ORIGINS);
  if (!frontend.length) return allowed.length ? allowed : '*';
  return [
    ...new Set([...frontend, ...(allowed.length ? allowed : DEV_ORIGINS)]),
  ];
}
