import request from 'supertest';
import app from '../app';
import { emailService } from '../services/email.service';
import { emailValidationService } from '../services/email-validation.service';

describe('Booking Submission & Meeting Link Flow', () => {
  it('should create booking, return 201 with meetingLink, and trigger emails without requiring payment', async () => {
    // Spy on emailService & DNS MX check for deterministic offline unit testing
    const mxSpy = jest
      .spyOn(emailValidationService, 'resolveMxRecords')
      .mockResolvedValue({ status: 'valid', mxHostCount: 1 });
    const userEmailSpy = jest.spyOn(emailService, 'sendBookingConfirmationToUser').mockResolvedValue(undefined as any);
    const adminEmailSpy = jest.spyOn(emailService, 'sendBookingNotificationToAdmin').mockResolvedValue(undefined as any);

    const bookingPayload = {
      name: 'Ramesh Sundaram',
      clientName: 'Ramesh Sundaram',
      email: 'ramesh.sundaram@testclient.com',
      companyName: 'Apex Industrial Systems',
      designation: 'Operations Lead',
      city: 'Coimbatore',
      country: 'India',
      phoneCountryCode: '+91',
      phoneNumber: '9876543210',
      contactMethod: 'WhatsApp',
      bestTimeToContact: 'Morning',

      primaryService: 'LabVIEW Engineering',
      industryDomain: 'Industrial Automation',
      solution: 'LabVIEW Development',
      servicesRequired: ['LabVIEW Engineering', 'LabVIEW Development', 'DAQ application'],
      subCategories: ['DAQ application', 'HMI / GUI development'],
      projectType: 'New System',
      targetTimeline: 'Within 1 Month',
      projectPriority: 'High',
      supportType: 'Remote support',

      applicationDescription: 'We need automated data acquisition and test panel integration for multi-sensor vibration logging.',
      developerLevel: 'Senior developer (1 developer)',
      developerCount: 1,
    };

    const res = await request(app)
      .post('/api/requirements')
      .send(bookingPayload);

    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toBeDefined();
    expect(res.body.data.meetingLink).toMatch(/^https:\/\/meet\.google\.com\//);
    expect(res.body.data.requirement.status).toBe('SUBMITTED');

    // Verify both User and Admin emails were called with the meeting link
    expect(userEmailSpy).toHaveBeenCalledTimes(1);
    expect(userEmailSpy).toHaveBeenCalledWith(
      'ramesh.sundaram@testclient.com',
      expect.objectContaining({
        clientName: 'Ramesh Sundaram',
        primaryService: 'LabVIEW Engineering',
        meetingLink: expect.stringMatching(/^https:\/\/meet\.google\.com\//),
      }),
      expect.stringMatching(/^https:\/\/meet\.google\.com\//)
    );

    expect(adminEmailSpy).toHaveBeenCalledTimes(1);
    expect(adminEmailSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        clientName: 'Ramesh Sundaram',
        companyName: 'Apex Industrial Systems',
        meetingLink: expect.stringMatching(/^https:\/\/meet\.google\.com\//),
      }),
      expect.stringMatching(/^https:\/\/meet\.google\.com\//)
    );

    userEmailSpy.mockRestore();
    adminEmailSpy.mockRestore();
    mxSpy.mockRestore();
  });

  it('uses configured official sender and admin recipient (info@vestinnovations.com fallback) without @vestsolutions.com', async () => {
    const prevAdmin = process.env.ADMIN_EMAIL;
    const prevConsult = process.env.CONSULTATION_TO_EMAIL;
    const prevFrom = process.env.SMTP_FROM;
    const prevUser = process.env.SMTP_USER;

    delete process.env.ADMIN_EMAIL;
    delete process.env.CONSULTATION_TO_EMAIL;
    delete process.env.SMTP_FROM;
    process.env.SMTP_USER = 'info@vestinnovations.com';

    const sendSpy = jest
      .spyOn(emailService as any, 'sendMailWithFallback')
      .mockResolvedValue({ messageId: 'ok' });

    await emailService.sendBookingNotificationToAdmin(
      {
        clientName: 'Anand Kumar',
        companyName: 'TechFab India',
        email: 'anand@techfab.com',
        phoneNumber: '9876543210',
        primaryService: 'LabVIEW Engineering',
        solution: 'Automated Test Systems',
      },
      'https://meet.google.com/abc-defg-hij'
    );

    expect(sendSpy).toHaveBeenCalledTimes(1);
    const mailOpts = sendSpy.mock.calls[0][0] as any;
    expect(mailOpts.from).toBe('"VEST Solutions" <info@vestinnovations.com>');
    expect(mailOpts.to).toBe('info@vestinnovations.com');
    expect(mailOpts.replyTo).toBe('anand@techfab.com');

    process.env.ADMIN_EMAIL = prevAdmin;
    process.env.CONSULTATION_TO_EMAIL = prevConsult;
    process.env.SMTP_FROM = prevFrom;
    process.env.SMTP_USER = prevUser;
    sendSpy.mockRestore();
  });

  it('notifies admin ONCE with Google Meet link on POST /api/requirements/notify-admin, then sends ONLY user email when skipAdminEmail=true on final submit', async () => {
    const mxSpy = jest
      .spyOn(emailValidationService, 'resolveMxRecords')
      .mockResolvedValue({ status: 'valid', mxHostCount: 1 });
    const userEmailSpy = jest.spyOn(emailService, 'sendBookingConfirmationToUser').mockResolvedValue(undefined as any);
    const adminEmailSpy = jest.spyOn(emailService, 'sendBookingNotificationToAdmin').mockResolvedValue(undefined as any);

    const previewRes = await request(app)
      .post('/api/requirements/notify-admin')
      .set('X-Forwarded-For', '203.0.113.88')
      .send({
        name: 'Praveen Kumar',
        clientName: 'Praveen Kumar',
        email: 'praveen@realcompany.com',
        companyName: 'Mechatronics Pvt Ltd',
        phoneNumber: '9876543210',
        primaryService: 'LabVIEW Engineering',
        industryDomain: 'Industrial Automation',
      });

    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.body.success).toBe(true);
    expect(previewRes.body.data.meetingLink).toMatch(/^https:\/\/meet\.google\.com\//);
    expect(adminEmailSpy).toHaveBeenCalledTimes(1);
    expect(adminEmailSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        clientName: 'Praveen Kumar',
        email: 'praveen@realcompany.com',
      }),
      previewRes.body.data.meetingLink
    );
    expect(userEmailSpy).not.toHaveBeenCalled();

    // Final Step 4 submit with skipAdminEmail=true + reused meetingLink -> ONLY user email sent
    const finalRes = await request(app)
      .post('/api/requirements')
      .set('X-Forwarded-For', '203.0.113.89')
      .send({
        name: 'Praveen Kumar',
        clientName: 'Praveen Kumar',
        email: 'praveen@realcompany.com',
        companyName: 'Mechatronics Pvt Ltd',
        phoneNumber: '9876543210',
        primaryService: 'LabVIEW Engineering',
        industryDomain: 'Industrial Automation',
        meetingLink: previewRes.body.data.meetingLink,
        skipAdminEmail: true,
      });

    expect(finalRes.statusCode).toBe(201);
    expect(finalRes.body.data.meetingLink).toBe(previewRes.body.data.meetingLink);
    expect(userEmailSpy).toHaveBeenCalledTimes(1);
    expect(userEmailSpy).toHaveBeenCalledWith(
      'praveen@realcompany.com',
      expect.objectContaining({ meetingLink: previewRes.body.data.meetingLink }),
      previewRes.body.data.meetingLink
    );
    // Admin still received ONLY 1 email total
    expect(adminEmailSpy).toHaveBeenCalledTimes(1);

    mxSpy.mockRestore();
    userEmailSpy.mockRestore();
    adminEmailSpy.mockRestore();
  });
});

