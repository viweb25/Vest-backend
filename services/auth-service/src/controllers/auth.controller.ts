import { Request, Response, NextFunction } from 'express';
import { authService } from '../services/auth.service';
import { AuthRequest } from '../middleware/auth.middleware';

export class AuthController {
  async register(req: Request, res: Response, next: NextFunction) {
    try {
      const user = await authService.register(
        req.body,
        req.ip || req.socket.remoteAddress || '',
        req.headers['user-agent'] || ''
      );
      
      res.status(201).json({
        success: true,
        message: 'Registration successful. Please verify your email.',
        user,
      });
    } catch (error) {
      next(error);
    }
  }

  async login(req: Request, res: Response, next: NextFunction) {
    try {
      const { user, accessToken, refreshToken } = await authService.login(
        req.body,
        req.ip || req.socket.remoteAddress || '',
        req.headers['user-agent'] || ''
      );
      
      const domain = process.env.COOKIE_DOMAIN || undefined;
      const isProd = process.env.NODE_ENV === 'production';

      res.cookie('refresh_token', refreshToken, {
        httpOnly: true,
        secure: isProd,
        sameSite: 'lax',
        domain,
        maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
      });
      
      // Optionally store access token in cookie too, or return in body.
      // Next.js client component approach can work well with access token in memory or cookie.
      res.cookie('access_token', accessToken, {
        httpOnly: true,
        secure: isProd,
        sameSite: 'lax',
        domain,
        maxAge: 15 * 60 * 1000, // 15 mins
      });

      res.json({
        success: true,
        user,
      });
    } catch (error) {
      next(error);
    }
  }

  async logout(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const refreshToken = req.cookies?.refresh_token;
      
      if (req.user) {
        await authService.logout(req.user.id, refreshToken);
      }

      const domain = process.env.COOKIE_DOMAIN || undefined;
      const clearOpts = { ...(domain ? { domain } : {}), path: '/' };
      res.clearCookie('refresh_token', clearOpts);
      res.clearCookie('access_token', clearOpts);
      
      res.json({
        success: true,
        message: 'Logged out successfully',
      });
    } catch (error) {
      next(error);
    }
  }

  async refresh(req: Request, res: Response, next: NextFunction) {
    try {
      const oldRefreshToken = req.cookies?.refresh_token;
      
      if (!oldRefreshToken) {
        return res.status(401).json({
          success: false,
          message: 'No refresh token provided',
          code: 'NO_REFRESH_TOKEN'
        });
      }

      const { accessToken, refreshToken, user } = await authService.refreshSession(
        oldRefreshToken,
        req.ip || req.socket.remoteAddress || '',
        req.headers['user-agent'] || ''
      );

      const domain = process.env.COOKIE_DOMAIN || undefined;
      const isProd = process.env.NODE_ENV === 'production';

      res.cookie('refresh_token', refreshToken, {
        httpOnly: true,
        secure: isProd,
        sameSite: 'lax',
        domain,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });

      res.cookie('access_token', accessToken, {
        httpOnly: true,
        secure: isProd,
        sameSite: 'lax',
        domain,
        maxAge: 15 * 60 * 1000,
      });

      res.json({
        success: true,
        user,
      });
    } catch (error) {
      const domain = process.env.COOKIE_DOMAIN || undefined;
      const clearOpts = { ...(domain ? { domain } : {}), path: '/' };
      res.clearCookie('refresh_token', clearOpts);
      res.clearCookie('access_token', clearOpts);
      next(error);
    }
  }

  async getMe(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      if (!req.user) throw new Error('User missing from request');
      
      const user = await authService.getMe(req.user.id);
      
      res.json({
        success: true,
        user,
      });
    } catch (error) {
      next(error);
    }
  }

  async verifyEmail(req: Request, res: Response, next: NextFunction) {
    try {
      const token = (req.body?.token || req.query?.token) as string;
      if (!token) {
        return res.status(400).json({
          success: false,
          message: 'Verification token is required',
        });
      }

      const result = await authService.verifyEmail(token);
      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      next(error);
    }
  }

  async resendVerification(req: Request, res: Response, next: NextFunction) {
    try {
      const { email } = req.body;
      const result = await authService.resendVerification(email);
      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      next(error);
    }
  }

  async changeEmail(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      if (!req.user) throw new Error('User missing from request');
      const { newEmail, password } = req.body;
      const result = await authService.requestEmailChange(req.user.id, newEmail, password);
      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      next(error);
    }
  }
}

export const authController = new AuthController();
