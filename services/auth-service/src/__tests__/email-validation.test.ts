import { promises as dns } from 'dns';
import request from 'supertest';
import app from '../app';
import { emailValidationService } from '../services/email-validation.service';
import { emailService } from '../services/email.service';

describe('Email Syntax, Typo, Disposable & DNS MX Validation', () => {
  beforeEach(() => {
    emailValidationService.clearCacheForTest();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('1. accepts all legitimate personal and custom business email providers when valid MX records exist', async () => {
    jest.spyOn(dns, 'resolveMx').mockResolvedValue([
      { exchange: 'mx1.example-mail.com', priority: 10 },
    ]);

    const legitimateAddresses = [
      'alex@gmail.com',
      'cto@custom-workspace-company.io',
      'engineer@outlook.com',
      'ops@hotmail.com',
      'finance@company-m365.co.uk',
      'user@yahoo.com',
      'apple@icloud.com',
      'privacy@proton.me',
      'india@zohomail.in',
      'sales@vestinnovations.com',
    ];

    for (const addr of legitimateAddresses) {
      const result = await emailValidationService.validateEmail(addr);
      expect(result.valid).toBe(true);
      expect(result.mxValid).toBe(true);
      expect(result.reason).toBe('VALID');
    }
  });

  it('2. rejects malformed email syntax cleanly without hitting DNS', async () => {
    const dnsSpy = jest.spyOn(dns, 'resolveMx');

    const malformed = [
      '',
      'plainaddress',
      'missing-at.com',
      'user@.com',
      '.dotstart@gmail.com',
      'double..dot@gmail.com',
      'spaces in@gmail.com',
      'user@domain',
      'user@domain.123',
    ];

    for (const addr of malformed) {
      const result = await emailValidationService.validateEmail(addr);
      expect(result.valid).toBe(false);
    }

    expect(dnsSpy).not.toHaveBeenCalled();
  });

  it('3. detects common domain spelling mistakes and suggests the corrected email', async () => {
    const dnsSpy = jest.spyOn(dns, 'resolveMx');

    const res = await emailValidationService.validateEmail('karthik@gmial.com');
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('TYPO_DOMAIN');
    expect(res.suggestedEmail).toBe('karthik@gmail.com');
    expect(res.message).toContain('karthik@gmail.com');
    expect(dnsSpy).not.toHaveBeenCalled();
  });

  it('4. blocks known disposable and temporary email domains (including subdomains)', async () => {
    const dnsSpy = jest.spyOn(dns, 'resolveMx');

    const disposableList = [
      'tempuser@mailinator.com',
      'test@10minutemail.com',
      'burner@yopmail.com',
      'sub@mail.tempmail.org',
      'throwaway@guerrillamail.com',
    ];

    for (const addr of disposableList) {
      const res = await emailValidationService.validateEmail(addr);
      expect(res.valid).toBe(false);
      expect(res.reason).toBe('DISPOSABLE_DOMAIN');
    }

    expect(dnsSpy).not.toHaveBeenCalled();
  });

  it('5. rejects non-existent domains (ENOTFOUND / NXDOMAIN)', async () => {
    const notFoundErr: any = new Error('queryMx ENOTFOUND non-existent-vest-domain-999.com');
    notFoundErr.code = 'ENOTFOUND';
    jest.spyOn(dns, 'resolveMx').mockRejectedValue(notFoundErr);

    const res = await emailValidationService.validateEmail('user@non-existent-vest-domain-999.com');
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('DOMAIN_NOT_FOUND');
    expect(res.mxValid).toBe(false);
  });

  it('6. rejects domains with missing MX (ENODATA) or RFC 7505 Null MX (exchange ".")', async () => {
    const noDataErr: any = new Error('queryMx ENODATA domain-without-mx.com');
    noDataErr.code = 'ENODATA';
    jest.spyOn(dns, 'resolveMx').mockRejectedValueOnce(noDataErr);

    const noMxRes = await emailValidationService.validateEmail('user@domain-without-mx.com');
    expect(noMxRes.valid).toBe(false);
    expect(noMxRes.reason).toBe('NO_MX_RECORDS');

    // RFC 7505 Null MX record "." explicitly means domain accepts NO email
    jest.spyOn(dns, 'resolveMx').mockResolvedValueOnce([{ exchange: '.', priority: 0 }]);
    const nullMxRes = await emailValidationService.validateEmail('user@nullmx-domain.com');
    expect(nullMxRes.valid).toBe(false);
    expect(nullMxRes.reason).toBe('NO_MX_RECORDS');
  });

  it('7. handles DNS timeouts cleanly without crashing', async () => {
    const timeoutErr: any = new Error('queryMx ETIMEOUT slow-domain.com');
    timeoutErr.code = 'ETIMEOUT';
    jest.spyOn(dns, 'resolveMx').mockRejectedValue(timeoutErr);

    const res = await emailValidationService.validateEmail('user@slow-domain.com');
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('DNS_TIMEOUT');
  });

  it('8. exposes POST /api/requirements/validate-email and enforces validation on POST /api/requirements', async () => {
    jest.spyOn(dns, 'resolveMx').mockImplementation(async (domain: string) => {
      if (domain === 'realcompany.com') {
        return [{ exchange: 'aspmx.l.google.com', priority: 1 }];
      }
      const err: any = new Error('ENOTFOUND');
      err.code = 'ENOTFOUND';
      throw err;
    });

    const userSpy = jest.spyOn(emailService, 'sendBookingConfirmationToUser').mockResolvedValue(undefined as any);
    const adminSpy = jest.spyOn(emailService, 'sendBookingNotificationToAdmin').mockResolvedValue(undefined as any);

    const validRes = await request(app)
      .post('/api/requirements/validate-email')
      .set('X-Forwarded-For', '203.0.113.11')
      .send({ email: 'engineer@realcompany.com' });
    expect(validRes.statusCode).toBe(200);
    expect(validRes.body.valid).toBe(true);
    expect(validRes.body.mxValid).toBe(true);

    const typoRes = await request(app)
      .post('/api/requirements/validate-email')
      .set('X-Forwarded-For', '203.0.113.11')
      .send({ email: 'engineer@gmial.com' });
    expect(typoRes.statusCode).toBe(200);
    expect(typoRes.body.valid).toBe(false);
    expect(typoRes.body.suggestedEmail).toBe('engineer@gmail.com');

    // Direct booking submission with fake domain must be rejected with HTTP 400
    const blockedBooking = await request(app)
      .post('/api/requirements')
      .set('X-Forwarded-For', '203.0.113.12')
      .send({
        name: 'Test User',
        companyName: 'Test Co',
        email: 'fake@nonexistentdomain987.com',
        phoneNumber: '9876543210',
        primaryService: 'LabVIEW Engineering',
        industryDomain: 'Automotive',
      });
    expect(blockedBooking.statusCode).toBe(400);
    expect(userSpy).not.toHaveBeenCalled();
    expect(adminSpy).not.toHaveBeenCalled();
  });
});
