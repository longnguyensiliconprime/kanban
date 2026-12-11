const num = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : d);

export const config = {
  get port() { return num(process.env.PORT, 3101); },
  get jwtSecret() {
    const s = process.env.JWT_ACCESS_SECRET;
    if (!s || s.length < 32) throw new Error('JWT_ACCESS_SECRET must be set (>= 32 chars)');
    return s;
  },
  get accessTtl() { return num(process.env.ACCESS_TOKEN_TTL_SECONDS, 900); },
  get refreshTtlDays() { return num(process.env.REFRESH_TOKEN_TTL_DAYS, 30); },
  get webOrigin() { return process.env.WEB_ORIGIN ?? 'http://localhost:5191'; },
  get isProd() { return process.env.NODE_ENV === 'production'; },
  get throttleAuthLimit() { return num(process.env.THROTTLE_AUTH_LIMIT, 10); },
  get throttleDefaultLimit() { return num(process.env.THROTTLE_DEFAULT_LIMIT, 300); },
};
