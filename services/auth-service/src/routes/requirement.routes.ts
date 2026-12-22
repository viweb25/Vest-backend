import { Router, Request, Response, NextFunction } from 'express';
import { requirementController } from '../controllers/requirement.controller';
import { requireAuth, optionalAuth } from '../middleware/auth.middleware';
import { upload } from '../middleware/upload.middleware';
import { validate } from '../middleware/validate.middleware';
import { emailValidationRateLimiter, bookingLeadRateLimiter } from '../middleware/rate-limit.middleware';
import { requirementSchema, updateRequirementSchema, verifyPaymentSchema, validateRequirementEmailSchema } from '../validators/requirement.validator';

const router = Router();

// Real-time email syntax, disposable domain, typo & DNS MX check for /book Step 3
router.post('/validate-email', emailValidationRateLimiter, validate(validateRequirementEmailSchema), requirementController.validateEmail);

// Notify admin when client clicks Review & Submit on /book Step 3
router.post('/notify-admin', optionalAuth, bookingLeadRateLimiter, validate(requirementSchema), requirementController.notifyAdminOnReview);

// Create booking enquiry (optionalAuth allows both authenticated and guest submissions)
router.post('/', optionalAuth, validate(requirementSchema), requirementController.createRequirement);

// Get user requirements
router.get('/', requireAuth, requirementController.getRequirements);

// Get single requirement
router.get('/:id', optionalAuth, requirementController.getRequirementById);

// Update requirement
router.put('/:id', requireAuth, validate(updateRequirementSchema), requirementController.updateRequirement);

// Verify payment endpoint (kept for backward compatibility)
router.post('/:id/pay', optionalAuth, validate(verifyPaymentSchema), requirementController.verifyPayment);

// Document upload
router.post(
  '/:id/documents', 
  optionalAuth,
  (req: Request, res: Response, next: NextFunction) => {
    upload.single('document')(req, res, (err) => {
      if (err) {
        return res.status(400).json({ success: false, message: err.message });
      }
      next();
    });
  }, 
  requirementController.uploadDocument
);

export default router;
