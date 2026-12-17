import { Router } from 'express';
import { consultationController } from '../controllers/consultation.controller';
import { optionalAuth, requireAuth } from '../middleware/auth.middleware';
import { validate } from '../middleware/validate.middleware';
import { createConsultationSchema } from '../validators/consultation.validator';

const router = Router();

// Public + authenticated submission (stores in DB + sends admin & confirmation email)
router.post(
  '/',
  optionalAuth,
  validate(createConsultationSchema),
  consultationController.createConsultation
);

// Authenticated retrieval (users see their enquiries; admins see all)
router.get('/', requireAuth, consultationController.getConsultations);

// Lookup by reference ID
router.get('/:referenceId', optionalAuth, consultationController.getConsultationByReferenceId);

export default router;
