import { corsOrigins, DEV_ORIGINS } from './cors-origins';

describe('corsOrigins', () => {
  it('sem nenhuma variável mantém o comportamento antigo (*)', () => {
    expect(corsOrigins({})).toBe('*');
  });

  it('só ALLOWED_ORIGINS: usa a lista como antes', () => {
    expect(
      corsOrigins({ ALLOWED_ORIGINS: 'http://a.test, http://b.test' }),
    ).toEqual(['http://a.test', 'http://b.test']);
  });

  it('FRONTEND_ORIGIN sem ALLOWED_ORIGINS: Vercel + localhost', () => {
    expect(
      corsOrigins({ FRONTEND_ORIGIN: 'https://autouni.vercel.app/' }),
    ).toEqual(['https://autouni.vercel.app', ...DEV_ORIGINS]);
  });

  it('FRONTEND_ORIGIN com ALLOWED_ORIGINS: soma as duas, sem repetir', () => {
    expect(
      corsOrigins({
        FRONTEND_ORIGIN: 'https://autouni.vercel.app',
        ALLOWED_ORIGINS: 'http://localhost:5173,https://autouni.vercel.app',
      }),
    ).toEqual(['https://autouni.vercel.app', 'http://localhost:5173']);
  });
});
