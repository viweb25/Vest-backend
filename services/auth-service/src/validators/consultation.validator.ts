import { z } from 'zod';

export const createConsultationSchema = z.object({
  body: z.object({
    name: z
      .string({ required_error: 'Name is required' })
      .trim()
      .min(1, 'Name is required')
      .max(120, 'Name is too long'),
    companyName: z
      .string({ required_error: 'Company name is required' })
      .trim()
      .min(1, 'Company name is required')
      .max(160, 'Company name is too long'),
    email: z
      .string({ required_error: 'Email is required' })
      .trim()
      .email('Please provide a valid email address'),
    phoneCountryCode: z.string().trim().max(10).optional().default('+91'),
    phone: z
      .string({ required_error: 'Phone number is required' })
      .trim()
      .refine(
        (val) => {
          const digits = val.replace(/[^\d]/g, '');
          return digits.length >= 6 && digits.length <= 15;
        },
        { message: 'Please provide a valid 6–15 digit phone number.' }
      ),
    designation: z.string().trim().max(120).optional().default(''),
    location: z.string().trim().max(160).optional().default(''),
    requirements: z.string().trim().max(4000).optional().default(''),
    productId: z.string().trim().min(1).max(100).optional().default('general'),
    productName: z.string().trim().min(1).max(180).optional().default('Technical Product'),
    productType: z.string().trim().max(180).optional().default(''),
    productCategory: z.string().trim().max(120).optional().default(''),
    productDescription: z.string().trim().max(2500).optional().default(''),
  }),
});
