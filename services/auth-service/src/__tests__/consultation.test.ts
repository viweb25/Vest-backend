import request from 'supertest';
import app from '../app';
import { prisma } from '../lib/prisma';
import { emailService } from '../services/email.service';

describe('Product Consultation Enquiry API', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns 400 when required fields are missing or invalid', async () => {
    const res = await request(app)
      .post('/api/consultations')
      .send({
        name: 'Karthik',
        email: 'not-an-email',
      });

    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('stores consultation in database, triggers admin + user emails, and returns 201', async () => {
    const mockRecord = {
      id: '11111111-1111-1111-1111-111111111111',
      referenceId: 'VST-TEST99',
      userId: null,
      productId: 'teststand',
      productName: 'NI TestStand',
      productType: 'Test & Execution Platform',
      productCategory: 'Automated Test Executive Software',
      productDescription: 'Automated Test Management & Execution Platform',
      name: 'Karthik Subramanian',
      companyName: 'Acme Test Systems Pvt Ltd',
      email: 'karthik@acmetest.com',
      phoneCountryCode: '+91',
      phone: '9876543210',
      designation: 'Test Engineering Lead',
      location: 'Chennai, India',
      requirements: 'Automated multi-UUT parallel test execution.',
      status: 'NEW' as const,
      emailSent: false,
      ipAddress: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(null);
    const createSpy = jest
      .spyOn(prisma.productConsultation, 'create')
      .mockResolvedValue(mockRecord as any);
    const updateSpy = jest
      .spyOn(prisma.productConsultation, 'update')
      .mockResolvedValue({ ...mockRecord, emailSent: true } as any);

    const adminEmailSpy = jest
      .spyOn(emailService, 'sendConsultationNotificationToAdmin')
      .mockResolvedValue({ messageId: 'admin-msg' } as any);
    const userEmailSpy = jest
      .spyOn(emailService, 'sendConsultationConfirmationToUser')
      .mockResolvedValue({ messageId: 'user-msg' } as any);

    const res = await request(app)
      .post('/api/consultations')
      .send({
        productId: 'teststand',
        productName: 'NI TestStand',
        productType: 'Test & Execution Platform',
        productCategory: 'Automated Test Executive Software',
        productDescription: 'Automated Test Management & Execution Platform',
        name: 'Karthik Subramanian',
        companyName: 'Acme Test Systems Pvt Ltd',
        email: 'karthik@acmetest.com',
        phoneCountryCode: '+91',
        phone: '9876543210',
        designation: 'Test Engineering Lead',
        location: 'Chennai, India',
        requirements: 'Automated multi-UUT parallel test execution.',
      });

    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.referenceId).toBeDefined();
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith({
      where: { id: mockRecord.id },
      data: { emailSent: true },
    });
    expect(adminEmailSpy).toHaveBeenCalledTimes(1);
    expect(userEmailSpy).toHaveBeenCalledTimes(1);
  });
});
