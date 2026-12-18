import request from 'supertest';
import bcrypt from 'bcryptjs';
import app from '../app';
import { prisma } from '../lib/prisma';

describe('Login, Rate Limiting, Refresh & OAuth Scenarios', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('1. succeeds for valid email & password and sets httpOnly cookies', async () => {
    const passwordHash = await bcrypt.hash('ValidPass@123', 4);
    const mockUser = {
      id: 'user-valid-1',
      name: 'Valid User',
      email: 'valid@vest.com',
      passwordHash,
      emailVerified: true,
      status: 'ACTIVE',
      role: 'USER',
      googleId: null,
      githubId: null,
    };

    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(mockUser as any);
    jest.spyOn(prisma.loginAttempt, 'create').mockResolvedValue({} as any);
    jest.spyOn(prisma, '$transaction').mockResolvedValue([] as any);

    const res = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '10.10.10.1')
      .send({ email: 'valid@vest.com', password: 'ValidPass@123' });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.user.email).toBe('valid@vest.com');
    const cookies = res.headers['set-cookie'] as unknown as string[];
    expect(cookies.some((c) => c.startsWith('access_token='))).toBe(true);
    expect(cookies.some((c) => c.startsWith('refresh_token='))).toBe(true);
  });

  it('2. returns 401 with Invalid credentials for wrong password or unknown email', async () => {
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(null);
    jest.spyOn(prisma.loginAttempt, 'create').mockResolvedValue({} as any);

    const res = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '10.10.10.2')
      .send({ email: 'unknown@vest.com', password: 'WrongPassword1' });

    expect(res.statusCode).toBe(401);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toBe('Invalid credentials');
  });

  it('3. returns 403 with verification prompt for unverified email', async () => {
    const passwordHash = await bcrypt.hash('ValidPass@123', 4);
    const unverifiedUser = {
      id: 'user-unverified-1',
      name: 'Unverified User',
      email: 'unverified@vest.com',
      passwordHash,
      emailVerified: false,
      status: 'ACTIVE',
      role: 'USER',
      googleId: null,
      githubId: null,
    };

    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(unverifiedUser as any);
    jest.spyOn(prisma.loginAttempt, 'create').mockResolvedValue({} as any);

    const res = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '10.10.10.3')
      .send({ email: 'unverified@vest.com', password: 'ValidPass@123' });

    expect(res.statusCode).toBe(403);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toBe('Please verify your email address before logging in.');
  });

  it('4. supports Google OAuth initiation and rejects password login on Google-only account cleanly', async () => {
    const googleUser = {
      id: 'user-google-1',
      name: 'Google User',
      email: 'google@vest.com',
      passwordHash: null,
      emailVerified: true,
      status: 'ACTIVE',
      role: 'USER',
      googleId: 'google-oauth-id-123',
      githubId: null,
    };

    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(googleUser as any);

    const pwLoginRes = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '10.10.10.4')
      .send({ email: 'google@vest.com', password: 'AnyPassword123' });

    expect(pwLoginRes.statusCode).toBe(401);
    expect(pwLoginRes.body.message).toContain('Continue with Google');

    const prevId = process.env.GOOGLE_CLIENT_ID;
    const prevCb = process.env.GOOGLE_CALLBACK_URL;
    process.env.GOOGLE_CLIENT_ID = 'test-client-id';
    process.env.GOOGLE_CALLBACK_URL = 'http://localhost:4000/api/auth/google/callback';

    const oauthRes = await request(app).get('/api/auth/google');
    expect(oauthRes.statusCode).toBe(302);
    expect(oauthRes.headers.location).toContain('https://accounts.google.com/o/oauth2/v2/auth');

    process.env.GOOGLE_CLIENT_ID = prevId;
    process.env.GOOGLE_CALLBACK_URL = prevCb;
  });

  it('5. rate-limits after 15 failed attempts with HTTP 429', async () => {
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(null);
    jest.spyOn(prisma.loginAttempt, 'create').mockResolvedValue({} as any);

    const ip = '10.10.10.50';
    for (let i = 0; i < 15; i++) {
      const failRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', ip)
        .send({ email: 'brute@vest.com', password: 'WrongPassword1' });
      expect(failRes.statusCode).toBe(401);
    }

    const blockedRes = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', ip)
      .send({ email: 'brute@vest.com', password: 'WrongPassword1' });

    expect(blockedRes.statusCode).toBe(429);
    expect(blockedRes.body.message).toBe(
      'Too many login attempts from this IP, please try again after 15 minutes'
    );
  });

  it('6. does NOT count successful logins toward the 15-request rate limit (skipSuccessfulRequests)', async () => {
    const passwordHash = await bcrypt.hash('ValidPass@123', 4);
    const mockUser = {
      id: 'user-valid-2',
      name: 'Repeat User',
      email: 'repeat@vest.com',
      passwordHash,
      emailVerified: true,
      status: 'ACTIVE',
      role: 'USER',
      googleId: null,
      githubId: null,
    };

    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(mockUser as any);
    jest.spyOn(prisma.loginAttempt, 'create').mockResolvedValue({} as any);
    jest.spyOn(prisma, '$transaction').mockResolvedValue([] as any);

    const ip = '10.10.10.60';
    for (let i = 0; i < 18; i++) {
      const res = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', ip)
        .send({ email: 'repeat@vest.com', password: 'ValidPass@123' });
      expect(res.statusCode).toBe(200);
    }
  });

  it('7. returns 401 NO_REFRESH_TOKEN when /api/auth/refresh is called without cookie', async () => {
    const res = await request(app).post('/api/auth/refresh');

    expect(res.statusCode).toBe(401);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('NO_REFRESH_TOKEN');
    expect(res.body.message).toBe('No refresh token provided');
  });
});
