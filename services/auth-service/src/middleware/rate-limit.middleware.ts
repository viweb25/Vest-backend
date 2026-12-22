import crypto from 'crypto';
import net from 'net';
import { NextFunction, Request, Response } from 'express';
import rateLimit, { RateLimitRequestHandler } from 'express-rate-limit';
import { AppError } from '../utils/errors';
import { logger } from '../utils/logger';

interface RateLimitRequest extends Request {
  rateLimit?: {
    limit: number;
    used: number;
    remaining: number;
    resetTime?: Date;
  };
}

/**
 * Normalize an IP address string (e.g. convert IPv4-mapped IPv6 `::ffff:x.x.x.x` to `x.x.x.x`).
 */
export function normalizeIp(ip?: string | null): string {
  if (!ip) {
    return '';
  }
  const trimmed = ip.trim();
  if (trimmed.toLowerCase().startsWith('::ffff:')) {
    const mappedIpv4 = trimmed.slice(7);
    if (net.isIPv4(mappedIpv4)) {
      return mappedIpv4;
    }
  }
  return trimmed;
}

/**
 * Parse comma-separated X-Forwarded-For entries cleanly without logging raw upstream payloads.
 */
export function parseForwardedForEntries(header: string | string[] | undefined): string[] {
  if (!header) {
    return [];
  }
  const raw = Array.isArray(header) ? header.join(',') : header;
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * Resolve the canonical client IP for rate limiting, respecting Express `trust proxy`.
 * Optional `TRUST_REAL_IP_HEADER=true` reads `X-Real-IP` only when the direct TCP socket
 * peer is itself a trusted proxy (never from untrusted direct clients).
 */
export function resolveClientIp(req: Request): string {
  const trustProxyFn = req.app?.get?.('trust proxy fn') as
    | ((addr: string, hopIndex: number) => boolean)
    | undefined;
  const socketIp = normalizeIp(req.socket?.remoteAddress);
  const directPeerTrusted =
    typeof trustProxyFn === 'function' && socketIp ? trustProxyFn(socketIp, 0) : false;

  if (process.env.TRUST_REAL_IP_HEADER === 'true' && directPeerTrusted) {
    const rawRealIp = Array.isArray(req.headers['x-real-ip'])
      ? req.headers['x-real-ip'][0]
      : req.headers['x-real-ip'];
    const normalizedRealIp = normalizeIp(rawRealIp);
    if (normalizedRealIp && net.isIP(normalizedRealIp) !== 0) {
      return normalizedRealIp;
    }
  }

  const expressIp = normalizeIp(req.ip);
  if (expressIp) {
    return expressIp;
  }

  return socketIp || 'unknown';
}

export function hashRateLimitKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
}

const baseLoginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15, // Limit each IP to 15 failed login requests per 15 minutes
  skipSuccessfulRequests: true,
  keyGenerator: (req) => resolveClientIp(req),
  message: 'Too many login attempts from this IP, please try again after 15 minutes',
  handler: (req, res, next, options) => {
    next(new AppError(options.message, options.statusCode, 'RATE_LIMIT_ERROR'));
  },
  standardHeaders: true,
  legacyHeaders: false,
});

function loginRateLimiterWithDiagnostics(
  req: RateLimitRequest,
  res: Response,
  next: NextFunction
) {
  if (process.env.RATE_LIMIT_DIAGNOSTICS !== 'false') {
    res.once('finish', () => {
      const resolvedIp = resolveClientIp(req);
      const forwardedEntries = parseForwardedForEntries(req.headers['x-forwarded-for']);
      const blocked = res.statusCode === 429;
      const diagnosticPayload = {
        message: blocked
          ? 'Login rate limit blocked request'
          : 'Login rate limit diagnostic',
        requestIp: resolvedIp,
        forwardedIpCount: forwardedEntries.length,
        rateLimitKeyHash: hashRateLimitKey(resolvedIp),
        limit: req.rateLimit?.limit ?? 15,
        used: req.rateLimit?.used ?? null,
        remaining: req.rateLimit?.remaining ?? null,
        blocked,
        statusCode: res.statusCode,
        trustProxy: String(req.app?.get?.('trust proxy')),
        hasXRealIp: Boolean(req.headers['x-real-ip']),
        hasCfConnectingIp: Boolean(req.headers['cf-connecting-ip']),
      };

      if (blocked) {
        logger.warn(diagnosticPayload);
      } else {
        logger.info(diagnosticPayload);
      }
    });
  }

  return baseLoginRateLimiter(req, res, next);
}

export const loginRateLimiter = Object.assign(
  loginRateLimiterWithDiagnostics,
  baseLoginRateLimiter
) as RateLimitRequestHandler;

export const registerRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // Limit each IP to 10 registration requests per 15 minutes
  keyGenerator: (req) => resolveClientIp(req),
  message: 'Too many registration attempts from this IP, please try again after 15 minutes',
  handler: (req, res, next, options) => {
    next(new AppError(options.message, options.statusCode, 'RATE_LIMIT_ERROR'));
  },
  standardHeaders: true,
  legacyHeaders: false,
});

export const resendVerificationRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // Limit each IP to 5 resend verification requests per 15 minutes
  keyGenerator: (req) => resolveClientIp(req),
  message: 'Too many verification email requests from this IP, please try again later',
  handler: (req, res, next, options) => {
    next(new AppError(options.message, options.statusCode, 'RATE_LIMIT_ERROR'));
  },
  standardHeaders: true,
  legacyHeaders: false,
});

export const emailValidationRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 45, // Limit each IP to 45 DNS email checks per minute
  keyGenerator: (req) => resolveClientIp(req),
  message: 'Too many email validation checks from this IP, please wait a moment',
  handler: (req, res, next, options) => {
    next(new AppError(options.message, options.statusCode, 'RATE_LIMIT_ERROR'));
  },
  standardHeaders: true,
  legacyHeaders: false,
});

export const bookingLeadRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20, // Limit each IP to 20 review-stage admin alert requests per 15 minutes
  keyGenerator: (req) => resolveClientIp(req),
  message: 'Too many booking requests from this IP, please wait a few minutes',
  handler: (req, res, next, options) => {
    next(new AppError(options.message, options.statusCode, 'RATE_LIMIT_ERROR'));
  },
  standardHeaders: true,
  legacyHeaders: false,
});

export const apiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // Limit each IP to 100 requests per windowMs
  keyGenerator: (req) => resolveClientIp(req),
  message: 'Too many requests from this IP, please try again after 15 minutes',
  handler: (req, res, next, options) => {
    next(new AppError(options.message, options.statusCode, 'RATE_LIMIT_ERROR'));
  },
  standardHeaders: true,
  legacyHeaders: false,
});
