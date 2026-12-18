import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { AppError, AuthenticationError, AuthorizationError, ConflictError, NotFoundError } from '../utils/errors';
import { emailService } from './email.service';
import { logger } from '../utils/logger';

export class AuthService {
  private hashVerificationToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  private getVerificationExpiryHours(): number {
    const parsed = parseFloat(process.env.EMAIL_VERIFICATION_EXPIRES_HOURS || '24');
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 24;
  }

  private generateTokens(userId: string) {
    const accessToken = jwt.sign(
      { id: userId },
      process.env.JWT_ACCESS_SECRET || 'supersecret_access',
      { expiresIn: (process.env.ACCESS_TOKEN_EXPIRES_IN || '15m') as any }
    );

    const refreshToken = crypto.randomBytes(40).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(refreshToken).digest('hex');

    return { accessToken, refreshToken, tokenHash };
  }

  async register(data: any, ipAddress: string, userAgent: string) {
    const normalizedEmail = String(data.email || '').trim().toLowerCase();
    const displayName = String(data.name || '').trim() || normalizedEmail.split('@')[0];

    const existingUser = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existingUser) {
      throw new ConflictError('Email already in use');
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(data.password, salt);

    const rawToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = this.hashVerificationToken(rawToken);
    const expiresHours = this.getVerificationExpiryHours();
    const expiresAt = new Date(Date.now() + expiresHours * 60 * 60 * 1000);

    let user: any;
    try {
      user = await prisma.$transaction(async (tx) => {
        const createdUser = await tx.user.create({
          data: {
            name: displayName,
            email: normalizedEmail,
            passwordHash,
            emailVerified: false,
            profile: {
              create: {},
            },
          },
        });

        await tx.emailVerificationToken.create({
          data: {
            userId: createdUser.id,
            token: hashedToken,
            expiresAt,
          },
        });

        return createdUser;
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        throw new ConflictError('Email already in use');
      }
      throw err;
    }

    try {
      await emailService.sendVerificationEmail(user.email, rawToken, user.name, expiresHours);
    } catch (err: any) {
      logger.error({
        message: 'Failed to send verification email during registration',
        userId: user.id,
        error: err?.message,
      });
    }

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      emailVerified: user.emailVerified,
    };
  }

  async login(data: any, ipAddress: string, userAgent: string) {
    const user = await prisma.user.findUnique({ where: { email: data.email } });

    if (!user) {
      await prisma.loginAttempt.create({
        data: { email: data.email, ipAddress, success: false },
      });
      throw new AuthenticationError('Invalid credentials');
    }

    if (!user.passwordHash && (user.googleId || user.githubId)) {
      throw new AuthenticationError(
        'This account uses Google Sign-In. Please click Continue with Google.'
      );
    }

    const isMatch = user.passwordHash ? await bcrypt.compare(data.password, user.passwordHash) : false;

    await prisma.loginAttempt.create({
      data: { userId: user.id, email: data.email, ipAddress, success: isMatch },
    });

    if (!isMatch) {
      throw new AuthenticationError('Invalid credentials');
    }

    if (user.status !== 'ACTIVE') {
      throw new AuthenticationError('User account is not active');
    }

    if (!user.emailVerified) {
      throw new AuthorizationError('Please verify your email address before logging in.');
    }

    const { accessToken, refreshToken, tokenHash } = this.generateTokens(user.id);

    const daysMatch = (process.env.REFRESH_TOKEN_EXPIRES_IN || '7d').match(/(\d+)d/);
    const days = daysMatch ? parseInt(daysMatch[1]) : 7;
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    await prisma.$transaction([
      prisma.refreshToken.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt,
          ipAddress,
          userAgent,
        },
      }),
      prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() }
      }),
      prisma.auditLog.create({
        data: { userId: user.id, action: 'LOGIN', ipAddress }
      })
    ]);

    return {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        emailVerified: user.emailVerified,
        role: user.role
      },
      accessToken,
      refreshToken,
    };
  }

  async logout(userId: string, refreshToken: string | undefined) {
    if (refreshToken) {
      const tokenHash = crypto.createHash('sha256').update(refreshToken).digest('hex');
      await prisma.refreshToken.updateMany({
        where: { userId, tokenHash },
        data: { revokedAt: new Date() },
      });
    }

    await prisma.auditLog.create({
      data: { userId, action: 'LOGOUT' }
    });
  }

  async refreshSession(oldRefreshToken: string, ipAddress: string, userAgent: string) {
    const tokenHash = crypto.createHash('sha256').update(oldRefreshToken).digest('hex');

    const rt = await prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!rt) {
      throw new AuthenticationError('Invalid refresh token');
    }

    if (rt.revokedAt) {
      // Token reuse detected - revoke all tokens for this user
      await prisma.refreshToken.updateMany({
        where: { userId: rt.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await prisma.auditLog.create({
        data: { userId: rt.userId, action: 'TOKEN_REUSE_DETECTED', ipAddress }
      });
      throw new AuthenticationError('Session terminated due to security violation');
    }

    if (rt.expiresAt < new Date()) {
      throw new AuthenticationError('Refresh token expired');
    }

    if (rt.user.status !== 'ACTIVE') {
      throw new AuthenticationError('User account is not active');
    }

    // Revoke old token
    await prisma.refreshToken.update({
      where: { id: rt.id },
      data: { revokedAt: new Date() },
    });

    const { accessToken, refreshToken, tokenHash: newTokenHash } = this.generateTokens(rt.userId);

    const daysMatch = (process.env.REFRESH_TOKEN_EXPIRES_IN || '7d').match(/(\d+)d/);
    const days = daysMatch ? parseInt(daysMatch[1]) : 7;
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    await prisma.refreshToken.create({
      data: {
        userId: rt.userId,
        tokenHash: newTokenHash,
        expiresAt,
        ipAddress,
        userAgent,
      },
    });

    return {
      accessToken,
      refreshToken,
      user: {
        id: rt.user.id,
        name: rt.user.name,
        email: rt.user.email,
        emailVerified: rt.user.emailVerified,
        role: rt.user.role
      }
    };
  }

  async getMe(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true, emailVerified: true, role: true, profile: true }
    });
    if (!user) throw new NotFoundError('User not found');
    return user;
  }

  async handleOAuthLogin(provider: 'google' | 'github', providerId: string, email: string, name: string, ipAddress: string, userAgent: string) {
    let user = await prisma.user.findFirst({
      where: {
        OR: [
          { googleId: provider === 'google' ? providerId : undefined },
          { githubId: provider === 'github' ? providerId : undefined },
          { email }
        ]
      }
    });

    if (user) {
      if (user.status !== 'ACTIVE') {
        throw new AuthenticationError('User account is not active');
      }

      const updateData: any = { lastLoginAt: new Date() };
      if (provider === 'google' && !user.googleId) updateData.googleId = providerId;
      if (provider === 'github' && !user.githubId) updateData.githubId = providerId;
      if (!user.emailVerified) updateData.emailVerified = true;

      user = await prisma.user.update({
        where: { id: user.id },
        data: updateData
      });
    } else {
      user = await prisma.user.create({
        data: {
          email,
          name,
          emailVerified: true,
          googleId: provider === 'google' ? providerId : null,
          githubId: provider === 'github' ? providerId : null,
          lastLoginAt: new Date(),
          profile: {
            create: {}
          }
        }
      });
    }

    const { accessToken, refreshToken, tokenHash } = this.generateTokens(user.id);

    const daysMatch = (process.env.REFRESH_TOKEN_EXPIRES_IN || '7d').match(/(\d+)d/);
    const days = daysMatch ? parseInt(daysMatch[1]) : 7;
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    await prisma.$transaction([
      prisma.refreshToken.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt,
          ipAddress,
          userAgent,
        },
      }),
      prisma.auditLog.create({
        data: { userId: user.id, action: `OAUTH_LOGIN_${provider.toUpperCase()}`, ipAddress }
      })
    ]);

    return {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        emailVerified: user.emailVerified,
        role: user.role
      },
      accessToken,
      refreshToken,
    };
  }

  async verifyEmail(rawToken: string) {
    const cleanToken = String(rawToken || '').trim();
    if (!cleanToken) {
      throw new AuthenticationError('Verification token is required');
    }

    const hashedToken = this.hashVerificationToken(cleanToken);
    const verification = await prisma.emailVerificationToken.findUnique({
      where: { token: hashedToken },
      include: { user: true },
    });

    if (!verification) {
      throw new AuthenticationError(
        'Invalid or already used verification link. Please request a new verification email.'
      );
    }

    if (verification.expiresAt < new Date()) {
      await prisma.emailVerificationToken.delete({ where: { id: verification.id } }).catch(() => {});
      throw new AuthenticationError(
        'Verification link has expired. Please request a new verification email.'
      );
    }

    // Check if this token is an EMAIL_CHANGE token
    let newEmailToSet: string | null = null;
    try {
      const decoded = jwt.verify(
        cleanToken,
        process.env.JWT_ACCESS_SECRET || 'supersecret_access'
      ) as any;
      if (decoded && decoded.type === 'EMAIL_CHANGE' && decoded.newEmail) {
        newEmailToSet = decoded.newEmail;
      }
    } catch {
      // Regular registration tokens are random hex strings, ignore JWT verification failure
    }

    if (newEmailToSet) {
      const emailConflict = await prisma.user.findUnique({
        where: { email: newEmailToSet },
      });
      if (emailConflict && emailConflict.id !== verification.userId) {
        throw new ConflictError('This email is already in use by another account');
      }

      const oldEmail = verification.user.email;

      await prisma.$transaction(async (tx) => {
        const consumed = await tx.emailVerificationToken.deleteMany({
          where: { id: verification.id, token: hashedToken },
        });
        if (consumed.count === 0) {
          throw new AuthenticationError(
            'Invalid or already used verification link. Please request a new verification email.'
          );
        }

        await tx.user.update({
          where: { id: verification.userId },
          data: { email: newEmailToSet, emailVerified: true },
        });
        await tx.emailVerificationToken.deleteMany({
          where: { userId: verification.userId },
        });
        await tx.auditLog.create({
          data: {
            userId: verification.userId,
            action: 'EMAIL_CHANGED',
            details: `Email changed from ${oldEmail} to ${newEmailToSet}`,
          },
        });
      });

      try {
        await emailService.sendEmailChangeAlert(oldEmail, newEmailToSet);
      } catch (err: any) {
        logger.error({ message: 'Failed to send email change alert to old email', error: err?.message });
      }

      return {
        message: 'Email address updated successfully! You can now log in with your new email.',
        user: {
          id: verification.user.id,
          email: newEmailToSet,
          name: verification.user.name,
          emailVerified: true,
        },
      };
    }

    // Consume single-use token atomically and mark user verified
    await prisma.$transaction(async (tx) => {
      const consumed = await tx.emailVerificationToken.deleteMany({
        where: { id: verification.id, token: hashedToken },
      });
      if (consumed.count === 0) {
        throw new AuthenticationError(
          'Invalid or already used verification link. Please request a new verification email.'
        );
      }

      await tx.user.update({
        where: { id: verification.userId },
        data: { emailVerified: true },
      });
      await tx.emailVerificationToken.deleteMany({
        where: { userId: verification.userId },
      });
      await tx.auditLog.create({
        data: {
          userId: verification.userId,
          action: 'EMAIL_VERIFIED',
        },
      });
    });

    return {
      message:
        'Your email address has been successfully verified. Your account is now active. You can return to the VEST website and log in using your registered credentials.',
      user: {
        id: verification.user.id,
        email: verification.user.email,
        name: verification.user.name,
        emailVerified: true,
      },
    };
  }

  async requestEmailChange(userId: string, newEmail: string, password?: string) {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundError('User not found');
    }

    if (user.email.toLowerCase() === newEmail.toLowerCase()) {
      throw new ConflictError('New email must be different from your current email');
    }

    // Verify current password if user has a password set
    if (user.passwordHash) {
      if (!password) {
        throw new AuthenticationError('Current password is required to change your email');
      }
      const isMatch = await bcrypt.compare(password, user.passwordHash);
      if (!isMatch) {
        throw new AuthenticationError('Incorrect current password');
      }
    }

    // Check if new email is already taken
    const existingUser = await prisma.user.findUnique({ where: { email: newEmail } });
    if (existingUser) {
      throw new ConflictError('This email is already in use by another account');
    }

    // Delete any pending tokens for this user
    await prisma.emailVerificationToken.deleteMany({ where: { userId } });

    // Generate token encoding the new email
    const changeTokenPayload = {
      userId,
      newEmail: newEmail.toLowerCase(),
      type: 'EMAIL_CHANGE',
    };
    const expiresHours = this.getVerificationExpiryHours();
    const rawToken = jwt.sign(
      changeTokenPayload,
      process.env.JWT_ACCESS_SECRET || 'supersecret_access',
      { expiresIn: `${expiresHours}h` as any }
    );
    const hashedToken = this.hashVerificationToken(rawToken);

    await prisma.emailVerificationToken.create({
      data: {
        userId,
        token: hashedToken,
        expiresAt: new Date(Date.now() + expiresHours * 60 * 60 * 1000),
      },
    });

    try {
      await emailService.sendEmailChangeVerification(newEmail, rawToken, expiresHours);
    } catch (err: any) {
      logger.error({ message: 'Failed to send email change verification email', error: err?.message });
    }

    return {
      message: `A confirmation link has been sent to ${newEmail}. Please check your inbox and click the link to confirm.`,
      newEmail,
    };
  }

  async resendVerification(email: string) {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const genericMessage =
      'If an account exists with this email and is pending verification, a verification link has been sent.';

    const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (!user || user.emailVerified) {
      return { message: genericMessage };
    }

    const cooldownSeconds = parseInt(
      process.env.RESEND_VERIFICATION_COOLDOWN_SECONDS || '60',
      10
    );
    if (Number.isFinite(cooldownSeconds) && cooldownSeconds > 0) {
      const latestToken = await prisma.emailVerificationToken.findFirst({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
      });
      if (latestToken) {
        const elapsedSec = Math.floor((Date.now() - latestToken.createdAt.getTime()) / 1000);
        if (elapsedSec < cooldownSeconds) {
          // Silently enforce per-account cooldown without leaking account existence
          return { message: genericMessage };
        }
      }
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = this.hashVerificationToken(rawToken);
    const expiresHours = this.getVerificationExpiryHours();
    const expiresAt = new Date(Date.now() + expiresHours * 60 * 60 * 1000);

    await prisma.$transaction([
      prisma.emailVerificationToken.deleteMany({
        where: { userId: user.id },
      }),
      prisma.emailVerificationToken.create({
        data: {
          userId: user.id,
          token: hashedToken,
          expiresAt,
        },
      }),
    ]);

    try {
      await emailService.sendVerificationEmail(user.email, rawToken, user.name, expiresHours);
    } catch (err: any) {
      logger.error({
        message: 'Failed to resend verification email',
        userId: user.id,
        error: err?.message,
      });
    }

    return { message: genericMessage };
  }
}

export const authService = new AuthService();
