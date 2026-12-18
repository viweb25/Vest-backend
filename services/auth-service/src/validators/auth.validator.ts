import { z } from 'zod';

export const registerSchema = z.object({
  body: z.object({
    name: z
      .string()
      .trim()
      .min(2, 'Name must be at least 2 characters')
      .max(120, 'Name is too long')
      .optional(),
    email: z.string().trim().email('Invalid email format').transform((val) => val.toLowerCase()),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters')
      .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
      .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
      .regex(/[0-9]/, 'Password must contain at least one number')
      .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special character'),
    confirmPassword: z.string().min(1, 'Confirm Password is required'),
  }).refine((data) => data.password === data.confirmPassword, {
    message: "Passwords don't match",
    path: ["confirmPassword"], // path of error
  }),
});

export const loginSchema = z.object({
  body: z.object({
    email: z.string().email('Invalid email format').transform((val) => val.toLowerCase()),
    password: z.string().min(1, 'Password is required'),
  }),
});

export const forgotPasswordSchema = z.object({
  body: z.object({
    email: z.string().email('Invalid email format').transform((val) => val.toLowerCase()),
  }),
});

export const resetPasswordSchema = z.object({
  body: z.object({
    token: z.string().min(1, 'Token is required'),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters')
      .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
      .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
      .regex(/[0-9]/, 'Password must contain at least one number')
      .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special character'),
  }),
});

export const verifyEmailSchema = z
  .object({
    body: z
      .object({
        token: z.string().optional(),
      })
      .optional(),
    query: z
      .object({
        token: z.string().optional(),
      })
      .optional(),
  })
  .refine(
    (data) => Boolean((data.body?.token || data.query?.token)?.trim()),
    {
      message: 'Token is required',
      path: ['token'],
    }
  );

export const resendVerificationSchema = z.object({
  body: z.object({
    email: z.string().email('Invalid email format').transform((val) => val.toLowerCase()),
  }),
});

export const changeEmailSchema = z.object({
  body: z.object({
    newEmail: z.string().email('Invalid email format').transform((val) => val.toLowerCase()),
    password: z.string().optional(),
  }),
});
