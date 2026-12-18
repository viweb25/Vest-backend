import crypto from 'crypto';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import app from '../app';
import { prisma } from '../lib/prisma';
import { emailService } from '../services/email.service';

describe('Complete Email Verification Workflow', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('1. registers user with emailVerified=false, stores ONLY SHA-256 hashed token, and emails exact registered user', async () => {
    const emailSpy = jest
      .spyOn(emailService, 'sendVerificationEmail')
      .mockResolvedValue({ messageId: 'mock-msg-id' } as any);

    let storedTokenRecord: any = null;
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(null);
    jest.spyOn(prisma, '$transaction').mockImplementation(async (arg: any) => {
      if (typeof arg === 'function') {
        const fakeTx = {
          user: {
            create: jest.fn(async ({ data }: any) => ({
              id: 'u-reg-1',
              name: data.name,
              email: data.email,
              emailVerified: data.emailVerified,
            })),
          },
          emailVerificationToken: {
            create: jest.fn(async ({ data }: any) => {
              storedTokenRecord = data;
              return data;
            }),
          },
        };
        return arg(fakeTx);
      }
      return [];
    });

    const res = await request(app)
      .post('/api/auth/register')
      .set('X-Forwarded-For', '10.20.30.1')
      .send({
        name: 'Karthik Subramanian',
        email: 'Karthik.User@example.com',
        password: 'StrongPassword@1',
        confirmPassword: 'StrongPassword@1',
      });

    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.user.email).toBe('karthik.user@example.com');
    expect(res.body.user.name).toBe('Karthik Subramanian');
    expect(res.body.user.emailVerified).toBe(false);

    expect(emailSpy).toHaveBeenCalledTimes(1);
    const [recipient, rawToken, userName, expiresHours] = emailSpy.mock.calls[0];
    expect(recipient).toBe('karthik.user@example.com');
    expect(userName).toBe('Karthik Subramanian');
    expect(expiresHours).toBe(24);
    expect(rawToken).toMatch(/^[a-f0-9]{64}$/);

    // Verify stored token is SHA-256 hash of rawToken, NEVER rawToken itself
    const expectedHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    expect(storedTokenRecord.token).toBe(expectedHash);
    expect(storedTokenRecord.token).not.toBe(rawToken);
  });

  it('2. prevents duplicate registrations with HTTP 409', async () => {
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue({
      id: 'existing-u',
      email: 'dup@example.com',
    } as any);

    const res = await request(app)
      .post('/api/auth/register')
      .set('X-Forwarded-For', '10.20.30.2')
      .send({
        name: 'Duplicate User',
        email: 'dup@example.com',
        password: 'StrongPassword@1',
        confirmPassword: 'StrongPassword@1',
      });

    expect(res.statusCode).toBe(409);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toBe('Email already in use');
  });

  it('3. blocks unverified login with HTTP 403 and exact required message', async () => {
    const passwordHash = await bcrypt.hash('StrongPassword@1', 4);
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue({
      id: 'u-unverified',
      email: 'pending@example.com',
      name: 'Pending User',
      passwordHash,
      emailVerified: false,
      status: 'ACTIVE',
      role: 'USER',
      googleId: null,
      githubId: null,
    } as any);
    jest.spyOn(prisma.loginAttempt, 'create').mockResolvedValue({} as any);

    const res = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '10.20.30.3')
      .send({ email: 'pending@example.com', password: 'StrongPassword@1' });

    expect(res.statusCode).toBe(403);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toBe('Please verify your email address before logging in.');
  });

  it('4. verifies valid single-use hashed token, marks emailVerified=true, and rejects token reuse', async () => {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

    let tokenExists = true;
    jest.spyOn(prisma.emailVerificationToken, 'findUnique').mockImplementation((async ({ where }: any) => {
      if (tokenExists && where.token === hashedToken) {
        return {
          id: 'tok-1',
          userId: 'u-verify-1',
          token: hashedToken,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
          user: { id: 'u-verify-1', email: 'verify@example.com', name: 'Verified User' },
        };
      }
      return null;
    }) as any);

    jest.spyOn(prisma, '$transaction').mockImplementation(async (arg: any) => {
      if (typeof arg === 'function') {
        const fakeTx = {
          emailVerificationToken: {
            deleteMany: jest.fn(async ({ where }: any) => {
              if (where.token && tokenExists) {
                tokenExists = false;
                return { count: 1 };
              }
              if (where.userId) {
                tokenExists = false;
                return { count: 1 };
              }
              return { count: 0 };
            }),
          },
          user: {
            update: jest.fn(async () => ({ id: 'u-verify-1', emailVerified: true })),
          },
          auditLog: {
            create: jest.fn(async () => ({})),
          },
        };
        return arg(fakeTx);
      }
      return [];
    });

    const firstRes = await request(app).post('/api/auth/verify-email').send({ token: rawToken });
    expect(firstRes.statusCode).toBe(200);
    expect(firstRes.body.success).toBe(true);
    expect(firstRes.body.user.emailVerified).toBe(true);

    // Replay same token -> must be rejected
    const reuseRes = await request(app).post('/api/auth/verify-email').send({ token: rawToken });
    expect(reuseRes.statusCode).toBe(401);
    expect(reuseRes.body.success).toBe(false);
  });

  it('5. rejects expired verification tokens cleanly and removes them', async () => {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

    jest.spyOn(prisma.emailVerificationToken, 'findUnique').mockResolvedValue({
      id: 'tok-exp-1',
      userId: 'u-exp-1',
      token: hashedToken,
      expiresAt: new Date(Date.now() - 60_000),
      user: { id: 'u-exp-1', email: 'expired@example.com', name: 'Expired User' },
    } as any);
    const deleteSpy = jest.spyOn(prisma.emailVerificationToken, 'delete').mockResolvedValue({} as any);

    const res = await request(app).post('/api/auth/verify-email').send({ token: rawToken });
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toContain('expired');
    expect(deleteSpy).toHaveBeenCalledWith({ where: { id: 'tok-exp-1' } });
  });

  it('6. prevents email enumeration on resend-verification and invalidates previous tokens on valid resend', async () => {
    const emailSpy = jest
      .spyOn(emailService, 'sendVerificationEmail')
      .mockResolvedValue({ messageId: 'mock-msg-2' } as any);

    // Unknown user -> generic 200 without sending email
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValueOnce(null);
    const unknownRes = await request(app)
      .post('/api/auth/resend-verification')
      .set('X-Forwarded-For', '10.20.30.10')
      .send({ email: 'nonexistent@example.com' });
    expect(unknownRes.statusCode).toBe(200);
    expect(emailSpy).not.toHaveBeenCalled();

    // Existing unverified user past cooldown -> invalidates old token & creates hashed new one
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValueOnce({
      id: 'u-resend-1',
      email: 'resend@example.com',
      name: 'Resend User',
      emailVerified: false,
    } as any);
    jest.spyOn(prisma.emailVerificationToken, 'findFirst').mockResolvedValueOnce({
      createdAt: new Date(Date.now() - 120_000),
    } as any);
    const deleteManySpy = jest.spyOn(prisma.emailVerificationToken, 'deleteMany').mockResolvedValue({ count: 1 } as any);
    const createSpy = jest.spyOn(prisma.emailVerificationToken, 'create').mockResolvedValue({} as any);
    jest.spyOn(prisma, '$transaction').mockResolvedValue([{ count: 1 }, {}] as any);

    const validRes = await request(app)
      .post('/api/auth/resend-verification')
      .set('X-Forwarded-For', '10.20.30.11')
      .send({ email: 'resend@example.com' });
    expect(validRes.statusCode).toBe(200);
    expect(validRes.body.message).toBe(unknownRes.body.message);
    expect(deleteManySpy).toHaveBeenCalledWith({ where: { userId: 'u-resend-1' } });
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(emailSpy).toHaveBeenCalledTimes(1);
  });

  it('7. rate-limits repeated resend-verification requests from the same IP with HTTP 429', async () => {
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(null);
    const ip = '10.20.30.77';

    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .post('/api/auth/resend-verification')
        .set('X-Forwarded-For', ip)
        .send({ email: 'someone@example.com' });
      expect(r.statusCode).toBe(200);
    }

    const blocked = await request(app)
      .post('/api/auth/resend-verification')
      .set('X-Forwarded-For', ip)
      .send({ email: 'someone@example.com' });
    expect(blocked.statusCode).toBe(429);
  });

  it('8. builds HTML verification email using company sender identity and registering user recipient', async () => {
    const prevUser = process.env.SMTP_USER;
    const prevFrom = process.env.SMTP_FROM;
    const prevUrl = process.env.FRONTEND_URL;
    process.env.SMTP_USER = 'info@vestinnovations.com';
    process.env.SMTP_FROM = '"VEST Solutions" <info@vestinnovations.com>';
    process.env.FRONTEND_URL = 'https://vestinnovations.com';

    const sendSpy = jest
      .spyOn(emailService as any, 'sendMailWithFallback')
      .mockResolvedValue({ messageId: 'ok' });

    await emailService.sendVerificationEmail('newclient@company.com', 'rawtoken123', 'Arjun', 24);

    expect(sendSpy).toHaveBeenCalledTimes(1);
    const mailOpts = sendSpy.mock.calls[0][0] as any;
    expect(mailOpts.from).toBe('"VEST Solutions" <info@vestinnovations.com>');
    expect(mailOpts.to).toBe('newclient@company.com');
    expect(mailOpts.from).not.toContain('newclient@company.com');
    expect(mailOpts.html).toContain('Verify Your Email Address');
    expect(mailOpts.html).toContain('Arjun');
    expect(mailOpts.html).toContain('https://vestinnovations.com/verify-email?token=rawtoken123');
    expect(mailOpts.html).toContain('24 hours');
    expect(mailOpts.html).toContain('info@vestinnovations.com');

    process.env.SMTP_USER = prevUser;
    process.env.SMTP_FROM = prevFrom;
    process.env.FRONTEND_URL = prevUrl;
  });
});
