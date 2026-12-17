import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { query } from '../lib/db';
import { emailService } from './email.service';
import { logger } from '../utils/logger';
import { AuthorizationError, NotFoundError } from '../utils/errors';

export interface CreateConsultationInput {
  name: string;
  companyName: string;
  email: string;
  phoneCountryCode?: string;
  phone: string;
  designation?: string;
  location?: string;
  requirements?: string;
  productId?: string;
  productName?: string;
  productType?: string;
  productCategory?: string;
  productDescription?: string;
  ipAddress?: string;
}

function generateReferenceId(): string {
  const timePart = Date.now().toString(36).toUpperCase().slice(-5);
  const randPart = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `VST-${timePart}${randPart}`.slice(0, 12);
}

async function ensureConsultationTable(): Promise<void> {
  await query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ConsultationStatus') THEN
        CREATE TYPE "ConsultationStatus" AS ENUM ('NEW', 'CONTACTED', 'SCHEDULED', 'CLOSED');
      END IF;
    END$$;
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS "product_consultations" (
      "id" TEXT NOT NULL,
      "referenceId" TEXT NOT NULL,
      "userId" TEXT,
      "productId" TEXT NOT NULL,
      "productName" TEXT NOT NULL,
      "productType" TEXT,
      "productCategory" TEXT,
      "productDescription" TEXT,
      "name" TEXT NOT NULL,
      "companyName" TEXT NOT NULL,
      "email" TEXT NOT NULL,
      "phoneCountryCode" TEXT NOT NULL DEFAULT '+91',
      "phone" TEXT NOT NULL,
      "designation" TEXT,
      "location" TEXT,
      "requirements" TEXT,
      "status" "ConsultationStatus" NOT NULL DEFAULT 'NEW',
      "emailSent" BOOLEAN NOT NULL DEFAULT false,
      "ipAddress" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "product_consultations_pkey" PRIMARY KEY ("id")
    );
  `);

  await query(`CREATE UNIQUE INDEX IF NOT EXISTS "product_consultations_referenceId_key" ON "product_consultations"("referenceId");`);
  await query(`CREATE INDEX IF NOT EXISTS "product_consultations_email_idx" ON "product_consultations"("email");`);
  await query(`CREATE INDEX IF NOT EXISTS "product_consultations_productId_idx" ON "product_consultations"("productId");`);
}

export class ConsultationService {
  async createConsultation(userId: string | undefined, input: CreateConsultationInput) {
    const referenceId = generateReferenceId();

    const payload = {
      referenceId,
      productId: input.productId?.trim() || 'general',
      productName: input.productName?.trim() || 'Technical Product',
      productType: input.productType?.trim() || null,
      productCategory: input.productCategory?.trim() || null,
      productDescription: input.productDescription?.trim() || null,
      name: input.name.trim(),
      companyName: input.companyName.trim(),
      email: input.email.trim().toLowerCase(),
      phoneCountryCode: input.phoneCountryCode?.trim() || '+91',
      phone: input.phone.trim(),
      designation: input.designation?.trim() || null,
      location: input.location?.trim() || null,
      requirements: input.requirements?.trim() || null,
      ipAddress: input.ipAddress || null,
    };

    let effectiveUserId: string | null = userId || null;
    if (!effectiveUserId) {
      try {
        const existingUser = await prisma.user.findUnique({
          where: { email: payload.email },
          select: { id: true },
        });
        if (existingUser) {
          effectiveUserId = existingUser.id;
        }
      } catch {
        // Proceed without linking userId if lookup fails
      }
    }

    let consultation: any;

    const persistViaPrisma = async () =>
      prisma.productConsultation.create({
        data: {
          ...payload,
          userId: effectiveUserId,
          status: 'NEW',
          emailSent: false,
        },
      });

    try {
      consultation = await persistViaPrisma();
    } catch (err: any) {
      // Auto-create table cleanly if migration hasn't been applied on this database yet
      if (err?.code === 'P2021' || String(err?.message || '').includes('does not exist')) {
        await ensureConsultationTable();
        consultation = await persistViaPrisma();
      } else {
        throw err;
      }
    }

    if (effectiveUserId) {
      try {
        await prisma.auditLog.create({
          data: {
            userId: effectiveUserId,
            action: 'CREATE_PRODUCT_CONSULTATION',
            details: `Ref: ${referenceId}, Product: ${payload.productName}`,
            ipAddress: payload.ipAddress,
          },
        });
      } catch {
        // Non-critical audit log
      }
    }

    // Dispatch admin & user emails
    const emailResults = await Promise.allSettled([
      emailService.sendConsultationNotificationToAdmin(payload),
      emailService.sendConsultationConfirmationToUser(payload),
    ]);

    const adminEmailOk = emailResults[0].status === 'fulfilled' && Boolean(emailResults[0].value);

    if (adminEmailOk) {
      try {
        consultation = await prisma.productConsultation.update({
          where: { id: consultation.id },
          data: { emailSent: true },
        });
      } catch (updateErr: any) {
        logger.warn({
          message: 'Failed to update emailSent flag on consultation record',
          referenceId,
          error: updateErr?.message,
        });
      }
    }

    return consultation;
  }

  async getConsultations(userId: string, role: string, page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const isAdmin = role === 'ADMIN' || role === 'SUPER_ADMIN';
    const where = isAdmin ? {} : { userId };

    const [rows, total] = await Promise.all([
      prisma.productConsultation.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.productConsultation.count({ where }),
    ]);

    return {
      data: rows,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async getConsultationByReferenceId(
    referenceId: string,
    userId?: string,
    role?: string
  ) {
    const record = await prisma.productConsultation.findUnique({
      where: { referenceId },
    });

    if (!record) {
      throw new NotFoundError('Consultation enquiry not found');
    }

    const isAdmin = role === 'ADMIN' || role === 'SUPER_ADMIN';
    if (record.userId && userId && record.userId !== userId && !isAdmin) {
      throw new AuthorizationError('You do not have permission to view this enquiry');
    }

    return record;
  }
}

export const consultationService = new ConsultationService();
