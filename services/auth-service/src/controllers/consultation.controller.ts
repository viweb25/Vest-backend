import { Response, NextFunction } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { consultationService } from '../services/consultation.service';

export class ConsultationController {
  async createConsultation(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userId = req.user?.id;
      const ipAddress =
        (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
        req.socket?.remoteAddress ||
        undefined;

      const consultation = await consultationService.createConsultation(userId, {
        ...req.body,
        ipAddress,
      });

      res.status(201).json({
        success: true,
        referenceId: consultation.referenceId,
        message: 'Technical consultation request saved and notification email sent.',
        data: { consultation },
      });
    } catch (error) {
      next(error);
    }
  }

  async getConsultations(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      if (!req.user) {
        return res.status(401).json({ success: false, message: 'Authentication required' });
      }
      const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string, 10) || 20));

      const result = await consultationService.getConsultations(
        req.user.id,
        req.user.role,
        page,
        limit
      );

      res.json({
        success: true,
        data: result.data,
        meta: result.meta,
      });
    } catch (error) {
      next(error);
    }
  }

  async getConsultationByReferenceId(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const consultation = await consultationService.getConsultationByReferenceId(
        req.params.referenceId,
        req.user?.id,
        req.user?.role
      );

      res.json({
        success: true,
        data: { consultation },
      });
    } catch (error) {
      next(error);
    }
  }
}

export const consultationController = new ConsultationController();
