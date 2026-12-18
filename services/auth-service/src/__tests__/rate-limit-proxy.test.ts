import request from 'supertest';
import bcrypt from 'bcryptjs';
import app, { resolveTrustProxySetting } from '../app';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { hashRateLimitKey, normalizeIp } from '../middleware/rate-limit.middleware';

describe('Login Rate Limit & Proxy IP Isolation', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    app.set('trust proxy', resolveTrustProxySetting(undefined));
    delete process.env.TRUST_REAL_IP_HEADER;
    delete process.env.RATE_LIMIT_DIAGNOSTICS;
  });

  it('1. resolves different public IPs into independent rate-limit buckets (different networks)', async () => {
    const validHash = await bcrypt.hash('ValidPass@123', 4);
    const validUser = {
      id: 'user-friend-1',
      name: 'Friend User',
      email: 'friend@vest.com',
      passwordHash: validHash,
      emailVerified: true,
      status: 'ACTIVE',
      role: 'USER',
      googleId: null,
      githubId: null,
    };

    const laptopAIp = '203.0.113.10';
    const laptopBIp = '198.51.100.25';

    jest.spyOn(prisma.loginAttempt, 'create').mockResolvedValue({} as any);
    jest.spyOn(prisma, '$transaction').mockResolvedValue([] as any);

    // Laptop A exhausts all 15 failed login attempts
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(null);
    for (let i = 0; i < 15; i++) {
      const failRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', laptopAIp)
        .send({ email: 'usera@vest.com', password: 'WrongPassword1' });
      expect(failRes.statusCode).toBe(401);
    }

    const laptopABlocked = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', laptopAIp)
      .send({ email: 'usera@vest.com', password: 'WrongPassword1' });
    expect(laptopABlocked.statusCode).toBe(429);

    // Laptop B on a different internet connection attempts ONE failed login -> must NOT get 429
    const laptopBWrongPass = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', laptopBIp)
      .send({ email: 'friend@vest.com', password: 'WrongPassword1' });
    expect(laptopBWrongPass.statusCode).toBe(401);
    expect(laptopBWrongPass.headers['ratelimit-remaining']).toBe('14');

    // Laptop B logs in cleanly with valid credentials -> 200 OK
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(validUser as any);
    const laptopBSuccess = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', laptopBIp)
      .send({ email: 'friend@vest.com', password: 'ValidPass@123' });
    expect(laptopBSuccess.statusCode).toBe(200);
    expect(laptopBSuccess.body.success).toBe(true);
  });

  it('2. shares IP bucket for separate browser sessions behind the same public Wi-Fi NAT IP', async () => {
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(null);
    jest.spyOn(prisma.loginAttempt, 'create').mockResolvedValue({} as any);

    const sharedWifiNatIp = '203.0.113.99';

    // Session 1 exhausts 15 failed attempts on shared public IP
    for (let i = 0; i < 15; i++) {
      const r = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', sharedWifiNatIp)
        .set('User-Agent', 'Session-One-Browser')
        .send({ email: 's1@vest.com', password: 'WrongPassword1' });
      expect(r.statusCode).toBe(401);
    }

    // Separate session from the same public NAT IP is also rate-limited
    const session2Res = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', sharedWifiNatIp)
      .set('User-Agent', 'Session-Two-Browser')
      .send({ email: 's2@vest.com', password: 'WrongPassword1' });
    expect(session2Res.statusCode).toBe(429);
  });

  it('3. isolates clients behind a 2-hop proxy (Cloudflare/LB -> Nginx -> Express) when TRUST_PROXY=2', async () => {
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(null);
    jest.spyOn(prisma.loginAttempt, 'create').mockResolvedValue({} as any);

    const cloudflareEdgeIp = '172.68.10.5';
    const clientAIp = '203.0.113.201';
    const clientBIp = '198.51.100.202';

    // Configure 2 trusted proxy hops (Cloudflare + Nginx)
    app.set('trust proxy', resolveTrustProxySetting('2'));

    for (let i = 0; i < 15; i++) {
      const r = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', `${clientAIp}, ${cloudflareEdgeIp}`)
        .send({ email: 'cf1@vest.com', password: 'WrongPassword1' });
      expect(r.statusCode).toBe(401);
    }

    const clientABlocked = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', `${clientAIp}, ${cloudflareEdgeIp}`)
      .send({ email: 'cf1@vest.com', password: 'WrongPassword1' });
    expect(clientABlocked.statusCode).toBe(429);

    // Different client routed through the SAME Cloudflare POP IP gets an independent bucket
    const clientBAllowed = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', `${clientBIp}, ${cloudflareEdgeIp}`)
      .send({ email: 'cf2@vest.com', password: 'WrongPassword1' });
    expect(clientBAllowed.statusCode).toBe(401);
    expect(clientBAllowed.headers['ratelimit-remaining']).toBe('14');
  });

  it('4. supports Nginx X-Real-IP when TRUST_REAL_IP_HEADER=true from a trusted proxy, and blocks spoofed X-Real-IP from untrusted peers', async () => {
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(null);
    jest.spyOn(prisma.loginAttempt, 'create').mockResolvedValue({} as any);

    process.env.TRUST_REAL_IP_HEADER = 'true';
    app.set('trust proxy', resolveTrustProxySetting('1'));

    // Direct peer in Supertest is 127.0.0.1 (trusted by hop count 1 -> directPeerTrusted=true)
    const infoSpy = jest.spyOn(logger, 'info');
    await request(app)
      .post('/api/auth/login')
      .set('X-Real-IP', '203.0.113.150')
      .set('X-Forwarded-For', '203.0.113.150, 172.68.10.5')
      .send({ email: 'realip@vest.com', password: 'WrongPassword1' });

    const trustedCall = infoSpy.mock.calls.find(
      ([arg]) => arg?.message === 'Login rate limit diagnostic'
    );
    expect(trustedCall?.[0].requestIp).toBe('203.0.113.150');
    expect(trustedCall?.[0].forwardedIpCount).toBe(2);

    // When trust proxy is disabled (false), direct socket peer is NOT trusted -> X-Real-IP must be ignored
    infoSpy.mockClear();
    app.set('trust proxy', resolveTrustProxySetting('false'));
    await request(app)
      .post('/api/auth/login')
      .set('X-Real-IP', '9.9.9.9')
      .send({ email: 'spoof@vest.com', password: 'WrongPassword1' });

    const untrustedCall = infoSpy.mock.calls.find(
      ([arg]) => arg?.message === 'Login rate limit diagnostic'
    );
    expect(untrustedCall?.[0].requestIp).not.toBe('9.9.9.9');
  });

  it('5. emits safe diagnostic logs without exposing passwords, cookies, or tokens', async () => {
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(null);
    jest.spyOn(prisma.loginAttempt, 'create').mockResolvedValue({} as any);

    const infoSpy = jest.spyOn(logger, 'info');
    const warnSpy = jest.spyOn(logger, 'warn');
    const testIp = '192.0.2.77';

    await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', testIp)
      .set('Cookie', 'refresh_token=secret-cookie-value')
      .set('Authorization', 'Bearer secret-bearer-token')
      .send({ email: 'diag@vest.com', password: 'SuperSecretPassword!99' });

    const diagCall = infoSpy.mock.calls.find(
      ([arg]) => arg?.message === 'Login rate limit diagnostic'
    );
    expect(diagCall).toBeDefined();
    const payload = diagCall![0];
    expect(payload.requestIp).toBe(testIp);
    expect(payload.forwardedIpCount).toBe(1);
    expect(payload.rateLimitKeyHash).toBe(hashRateLimitKey(testIp));
    expect(payload.remaining).toBe(14);
    expect(payload.blocked).toBe(false);

    const serialized = JSON.stringify({ info: infoSpy.mock.calls, warn: warnSpy.mock.calls });
    expect(serialized).not.toContain('SuperSecretPassword!99');
    expect(serialized).not.toContain('secret-cookie-value');
    expect(serialized).not.toContain('secret-bearer-token');
  });

  it('6. refuses permissive TRUST_PROXY=true and normalizes IPv4-mapped IPv6 addresses', () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    expect(resolveTrustProxySetting('true')).toBe(1);
    expect(resolveTrustProxySetting('TRUE')).toBe(1);
    expect(resolveTrustProxySetting('2')).toBe(2);
    expect(resolveTrustProxySetting('loopback, 172.16.0.0/12')).toBe('loopback, 172.16.0.0/12');
    expect(normalizeIp('::ffff:203.0.113.10')).toBe('203.0.113.10');
  });
});
