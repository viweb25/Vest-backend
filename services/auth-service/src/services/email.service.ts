  import nodemailer from 'nodemailer';
import { logger } from '../utils/logger';

export class EmailService {
  private transporter: nodemailer.Transporter | null = null;
  private initPromise: Promise<void> | null = null;

  constructor() {
    this.initPromise = this.initTransporter();
  }

  private async initTransporter(): Promise<void> {
    if (process.env.NODE_ENV === 'test') {
      this.transporter = {
        sendMail: async () => ({ messageId: 'test-message-id' }),
      } as any;
      return;
    }

    try {
      const smtpPass = process.env.SMTP_PASSWORD || process.env.SMTP_PASS;
      if (process.env.SMTP_HOST && process.env.SMTP_USER && smtpPass) {
        const port = parseInt(process.env.SMTP_PORT || '587', 10);
        const secure = process.env.SMTP_SECURE === 'true' || port === 465;

        this.transporter = nodemailer.createTransport({
          host: process.env.SMTP_HOST,
          port,
          secure,
          auth: {
            user: process.env.SMTP_USER,
            pass: smtpPass,
          },
        });

        this.transporter
          .verify()
          .then(() => {
            logger.info({
              message: 'Primary SMTP transporter verified and ready',
              host: process.env.SMTP_HOST,
              port,
              secure,
              sender: this.getSenderAddress(),
              adminRecipient: this.getAdminRecipient(),
              consultationRecipient:
                process.env.CONSULTATION_TO_EMAIL || this.getAdminRecipient(),
            });
          })
          .catch((verifyErr: any) => {
            logger.error({
              message: 'Primary SMTP verification failed — emails will NOT deliver to real inboxes until fixed',
              host: process.env.SMTP_HOST,
              port,
              secure,
              user: process.env.SMTP_USER,
              code: verifyErr?.code,
              responseCode: verifyErr?.responseCode,
              error: verifyErr?.message,
            });
          });
      } else {
        if (process.env.NODE_ENV === 'production') {
          logger.error({
            message: 'Missing SMTP_HOST, SMTP_USER, or SMTP_PASSWORD/SMTP_PASS in production environment',
          });
          this.transporter = null;
          return;
        }
        const testAccount = await nodemailer.createTestAccount();
        this.transporter = nodemailer.createTransport({
          host: testAccount.smtp.host,
          port: testAccount.smtp.port,
          secure: testAccount.smtp.secure,
          auth: {
            user: testAccount.user,
            pass: testAccount.pass,
          },
        });
        logger.info(`Initialized fresh Ethereal test inbox: ${testAccount.user}`);
      }
    } catch (error: any) {
      logger.warn({ message: 'Failed initial SMTP setup, fallback will handle sending', error: error.message });
      this.transporter = null;
    }
  }

  private async getTransporter(): Promise<nodemailer.Transporter | null> {
    if (this.initPromise) {
      await this.initPromise;
    }
    if (!this.transporter) {
      this.initPromise = this.initTransporter();
      await this.initPromise;
    }
    return this.transporter;
  }

  /**
   * Safe email sender: in development, falls back to an Ethereal preview inbox on SMTP errors.
   * In production, logs exact SMTP failure details and rethrows so broken SMTP is never silently masked.
   */
  private async sendMailWithFallback(mailOptions: nodemailer.SendMailOptions, context: string): Promise<any> {
    try {
      const transporter = await this.getTransporter();
      if (!transporter) throw new Error('No SMTP transporter configured');

      const info = await transporter.sendMail(mailOptions);
      const previewUrl = nodemailer.getTestMessageUrl(info);
      logger.info(
        `${context} sent successfully from ${mailOptions.from} to ${mailOptions.to}. ${previewUrl ? `[Preview URL: ${previewUrl}]` : ''}`
      );
      return info;
    } catch (error: any) {
      logger.error({
        message: `Primary SMTP error for ${context}`,
        from: mailOptions.from,
        to: mailOptions.to,
        code: error?.code,
        responseCode: error?.responseCode,
        error: error?.message,
      });

      if (process.env.NODE_ENV === 'production') {
        throw error;
      }

      try {
        const freshAccount = await nodemailer.createTestAccount();
        const fallbackTransporter = nodemailer.createTransport({
          host: freshAccount.smtp.host,
          port: freshAccount.smtp.port,
          secure: freshAccount.smtp.secure,
          auth: {
            user: freshAccount.user,
            pass: freshAccount.pass,
          },
        });

        // Set from address to the fresh account so ethereal accepts it
        const fallbackOptions = {
          ...mailOptions,
          from: `"Vest Solutions" <${freshAccount.user}>`,
        };

        const info = await fallbackTransporter.sendMail(fallbackOptions);
        const previewUrl = nodemailer.getTestMessageUrl(info);
        logger.info(`✅ [FALLBACK SENT] ${context} delivered to test account!`);
        logger.info(`🔗 CLICK TO VIEW EMAIL PREVIEW: ${previewUrl}`);
        return info;
      } catch (fallbackErr: any) {
        logger.error({ message: `Both primary and fallback email sending failed for ${context}`, error: fallbackErr.message });
      }
    }
  }

  private getSenderAddress(): string {
    if (process.env.SMTP_FROM) {
      return process.env.SMTP_FROM;
    }
    const officialEmail =
      process.env.COMPANY_FROM_EMAIL ||
      process.env.SMTP_USER ||
      'info@vestinnovations.com';
    return `"VEST Solutions" <${officialEmail}>`;
  }

  private getAdminRecipient(): string {
    return (
      process.env.ADMIN_EMAIL ||
      process.env.CONSULTATION_TO_EMAIL ||
      process.env.COMPANY_FROM_EMAIL ||
      process.env.SMTP_USER ||
      'info@vestinnovations.com'
    );
  }

  private getVerificationBaseUrl(): string {
    const raw = (process.env.FRONTEND_URL || 'https://vestinnovations.com').replace(/\/+$/, '');
    if (
      process.env.NODE_ENV === 'production' &&
      raw.startsWith('http://') &&
      !raw.includes('localhost') &&
      !raw.includes('127.0.0.1')
    ) {
      return raw.replace(/^http:\/\//, 'https://');
    }
    return raw;
  }

  async sendVerificationEmail(
    to: string,
    token: string,
    userName?: string,
    expiresHours = 24
  ) {
    const frontendUrl = this.getVerificationBaseUrl();
    const url = `${frontendUrl}/verify-email?token=${encodeURIComponent(token)}`;
    const displayName = userName?.trim() || to.split('@')[0] || 'Valued Customer';
    const supportEmail = process.env.SUPPORT_EMAIL || 'info@vestinnovations.com';
    const expiryLabel =
      expiresHours === 1 ? '1 hour' : `${expiresHours} hours`;

    const mailOptions = {
      from: this.getSenderAddress(),
      to,
      replyTo: supportEmail,
      subject: 'Verify Your Email Address — VEST Solutions',
      text: [
        `Hello ${displayName},`,
        '',
        'Welcome to VEST Solutions! Thank you for registering an account with us.',
        'Please verify your email address to activate your account by opening the link below:',
        '',
        url,
        '',
        `This verification link will expire in ${expiryLabel} and can only be used once.`,
        '',
        `Need assistance? Contact our support team at ${supportEmail}.`,
        `© ${new Date().getFullYear()} VEST Innovations Private Limited. All rights reserved.`,
      ].join('\n'),
      html: `
        <!DOCTYPE html>
        <html lang="en">
          <body style="margin:0;padding:0;background-color:#F4F6F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0B2340;">
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F6F9;padding:32px 16px;">
              <tr>
                <td align="center">
                  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;">
                    <tr>
                      <td style="height:5px;background-color:#E7651A;font-size:0;line-height:0;">&nbsp;</td>
                    </tr>
                    <tr>
                      <td style="background-color:#0B2340;padding:24px 32px;">
                        <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                          <tr>
                            <td>
                              <span style="display:inline-block;background-color:#E7651A;color:#FFFFFF;font-weight:800;font-size:15px;padding:6px 10px;border-radius:6px;letter-spacing:0.5px;">V</span>
                              <span style="color:#FFFFFF;font-size:20px;font-weight:800;letter-spacing:0.5px;margin-left:10px;vertical-align:middle;">VEST Solutions</span>
                            </td>
                          </tr>
                        </table>
                      </td>
                    </tr>
                    <tr>
                      <td style="padding:32px;">
                        <h1 style="margin:0 0 14px 0;font-size:22px;line-height:1.3;font-weight:800;color:#0B2340;">
                          Verify Your Email Address
                        </h1>
                        <p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#334155;">
                          Hello <strong>${this.escapeHtml(displayName)}</strong>,
                        </p>
                        <p style="margin:0 0 24px 0;font-size:15px;line-height:1.6;color:#475569;">
                          Welcome to <strong>VEST Solutions</strong>. Thank you for creating an account with us. To complete your registration and activate access to engineering consultations, product enquiries, and project tracking, please verify your email address below.
                        </p>
                        <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 auto 24px auto;">
                          <tr>
                            <td align="center" style="border-radius:8px;background-color:#E7651A;">
                              <a href="${url}" target="_blank" style="display:inline-block;padding:14px 30px;font-size:14px;font-weight:800;letter-spacing:0.8px;text-transform:uppercase;color:#FFFFFF;text-decoration:none;border-radius:8px;">
                                Verify Email Address
                              </a>
                            </td>
                          </tr>
                        </table>
                        <div style="background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;padding:14px 16px;margin-bottom:20px;">
                          <p style="margin:0 0 6px 0;font-size:12px;font-weight:700;color:#0B2340;text-transform:uppercase;letter-spacing:0.6px;">
                            Security &amp; Expiration Notice
                          </p>
                          <p style="margin:0;font-size:13px;line-height:1.5;color:#64748B;">
                            This verification link is valid for <strong>${this.escapeHtml(expiryLabel)}</strong> and can only be used once. If you did not create a VEST Solutions account, you may safely ignore this email.
                          </p>
                        </div>
                        <p style="margin:0 0 6px 0;font-size:13px;line-height:1.5;color:#64748B;">
                          If the button above does not work, copy and paste this link into your browser:
                        </p>
                        <p style="margin:0;font-size:12px;line-height:1.5;word-break:break-all;">
                          <a href="${url}" target="_blank" style="color:#1D79C5;text-decoration:underline;">${url}</a>
                        </p>
                      </td>
                    </tr>
                    <tr>
                      <td style="background-color:#F8FAFC;border-top:1px solid #E2E8F0;padding:20px 32px;font-size:12px;line-height:1.6;color:#64748B;">
                        <p style="margin:0 0 4px 0;">
                          Need help? Contact us at <a href="mailto:${this.escapeHtml(supportEmail)}" style="color:#0B2340;font-weight:600;text-decoration:none;">${this.escapeHtml(supportEmail)}</a>
                        </p>
                        <p style="margin:0;color:#94A3B8;">
                          &copy; ${new Date().getFullYear()} VEST Innovations Private Limited. All rights reserved.
                        </p>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
            </table>
          </body>
        </html>
      `,
    };
    return this.sendMailWithFallback(mailOptions, 'Verification Email');
  }

  async sendEmailChangeVerification(newEmail: string, token: string, expiresHours = 24) {
    const frontendUrl = this.getVerificationBaseUrl();
    const url = `${frontendUrl}/verify-email?token=${encodeURIComponent(token)}`;
    const supportEmail = process.env.SUPPORT_EMAIL || 'info@vestinnovations.com';
    const mailOptions = {
      from: this.getSenderAddress(),
      to: newEmail,
      replyTo: supportEmail,
      subject: 'Confirm Your New Email Address — VEST Solutions',
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
          <div style="margin-bottom: 24px;">
            <h1 style="color: #0B2340; font-size: 22px; font-weight: 700; margin: 0;">VEST Solutions</h1>
          </div>
          <h2 style="color: #1e293b; font-size: 18px; font-weight: 600; margin-top: 0; margin-bottom: 12px;">Confirm Email Address Change</h2>
          <p style="color: #475569; font-size: 15px; line-height: 1.6; margin: 0 0 24px 0;">
            You requested to change your account email to <strong>${this.escapeHtml(newEmail)}</strong>. Please confirm this change within ${expiresHours} hours by clicking the button below:
          </p>
          <div style="margin: 28px 0; text-align: center;">
            <a href="${url}" target="_blank" style="background-color: #0B2340; color: #ffffff; padding: 14px 28px; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 15px; display: inline-block;">
              Confirm Email Change
            </a>
          </div>
          <p style="color: #64748b; font-size: 13px; line-height: 1.5; margin: 24px 0 0 0;">
            If the button doesn't work, copy and paste this link in your browser:<br/>
            <a href="${url}" style="color: #2563eb; word-break: break-all;">${url}</a>
          </p>
          <div style="margin-top: 32px; padding-top: 20px; border-top: 1px solid #f1f5f9; color: #94a3b8; font-size: 12px; line-height: 1.5;">
            <p style="margin: 0;">This confirmation link will expire in 24 hours.</p>
            <p style="margin: 4px 0 0 0;">If you did not request this change, please ignore this email or secure your account.</p>
          </div>
        </div>
      `,
    };
    await this.sendMailWithFallback(mailOptions, 'Email Change Verification');
  }

  async sendEmailChangeAlert(oldEmail: string, newEmail: string) {
    const mailOptions = {
      from: this.getSenderAddress(),
      to: oldEmail,
      subject: 'Security Notice: Your email address was updated - Vest Solutions',
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
          <div style="margin-bottom: 24px;">
            <h1 style="color: #0B2340; font-size: 22px; font-weight: 700; margin: 0;">Vest Solutions</h1>
          </div>
          <h2 style="color: #1e293b; font-size: 18px; font-weight: 600; margin-top: 0; margin-bottom: 12px;">Email Address Updated</h2>
          <p style="color: #475569; font-size: 15px; line-height: 1.6; margin: 0 0 24px 0;">
            The email address associated with your Vest Solutions account has been successfully changed to <strong>${newEmail}</strong>.
          </p>
          <p style="color: #64748b; font-size: 13px; line-height: 1.5;">
            If you did not authorize this change, please contact our support team immediately.
          </p>
        </div>
      `,
    };
    await this.sendMailWithFallback(mailOptions, 'Email Change Alert');
  }

  async sendPasswordResetEmail(to: string, token: string) {
    const url = `${this.getVerificationBaseUrl()}/reset-password?token=${encodeURIComponent(token)}`;
    const mailOptions = {
      from: this.getSenderAddress(),
      to,
      subject: 'Reset your password',
      html: `<p>You requested a password reset. Click the link below to reset your password:</p><p><a href="${url}">${url}</a></p>`,
    };
    await this.sendMailWithFallback(mailOptions, 'Password Reset Email');
  }

  async sendWelcomeEmail(to: string, name: string) {
    const mailOptions = {
      from: this.getSenderAddress(),
      to,
      subject: 'Welcome to Vest Solutions',
      html: `<p>Hi ${this.escapeHtml(name)},</p><p>Welcome to Vest Solutions! We are glad you are here.</p>`,
    };
    await this.sendMailWithFallback(mailOptions, 'Welcome Email');
  }

  /**
   * User Confirmation Email:
   * "Submitted successfully" + "Meeting Scheduled!" + Meeting link and time
   */
  async sendBookingConfirmationToUser(to: string, data: any, meetingLink: string) {
    const clientName = data.clientName || data.name || 'Valued Client';
    const serviceName = data.primaryService || 'LabVIEW & Industrial Automation Engineering';
    const solutionName = data.solution || 'Engineering Consultation';
    const scheduledTime = data.bestTimeToContact || 'Morning (9:00 AM - 12:00 PM IST)';
    const scheduledDate = new Date().toLocaleDateString('en-IN', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    const mailOptions = {
      from: this.getSenderAddress(),
      to,
      replyTo: process.env.SUPPORT_EMAIL || 'info@vestinnovations.com',
      subject: `Requirement Submitted Successfully - Meeting Scheduled!`,
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 620px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.05);">
          <!-- Top Header Banner -->
          <div style="background-color: #0B2540; padding: 28px 24px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 22px; font-weight: 800; letter-spacing: 0.5px;">VEST SOLUTIONS</h1>
            <p style="color: #94a3b8; margin: 4px 0 0 0; font-size: 13px;">Engineering &amp; Industrial Automation Consultation</p>
          </div>

          <div style="padding: 32px 28px;">
            <!-- Status Pill -->
            <div style="text-align: center; margin-bottom: 20px;">
              <span style="display: inline-block; background-color: #ECFDF5; color: #059669; font-size: 13px; font-weight: 800; padding: 6px 16px; border-radius: 9999px; border: 1px solid #A7F3D0; letter-spacing: 0.5px;">
                ✔ SUBMITTED SUCCESSFULLY
              </span>
            </div>

            <h2 style="color: #0B2540; margin: 0 0 10px 0; font-size: 22px; text-align: center;">Hello ${clientName},</h2>
            <p style="color: #475569; font-size: 15px; line-height: 1.6; margin: 0 0 24px 0; text-align: center;">
              Your engineering requirement has been <strong>submitted successfully</strong>! We have scheduled your consultation meeting with our engineering leads.
            </p>

            <!-- MEETING SCHEDULED BOX (Prominent) -->
            <div style="background: linear-gradient(135deg, #F0F8FD 0%, #E0F2FE 100%); border: 2px solid #1D79C5; border-radius: 16px; padding: 24px; margin: 24px 0; text-align: center; box-shadow: 0 6px 16px rgba(29, 121, 197, 0.1);">
              <div style="display: inline-block; background-color: #1D79C5; color: #ffffff; font-size: 11px; font-weight: 800; letter-spacing: 1px; text-transform: uppercase; padding: 4px 12px; border-radius: 9999px; margin-bottom: 12px;">
                📅 MEETING SCHEDULED!
              </div>
              <h3 style="color: #0B2540; font-size: 19px; margin: 0 0 8px 0; font-weight: 800;">Google Meet Consultation Room</h3>
              <p style="color: #334155; font-size: 14px; margin: 0 0 16px 0;">
                Click below to join your scheduled video discussion with our engineers:
              </p>

              <!-- Join Button -->
              <a href="${meetingLink}" target="_blank" style="display: inline-block; background-color: #1D79C5; color: #ffffff; text-decoration: none; padding: 14px 32px; border-radius: 9999px; font-weight: 800; font-size: 15px; box-shadow: 0 4px 14px rgba(29, 121, 197, 0.35); margin-bottom: 12px;">
                🎥 Join Google Meet
              </a>

              <div style="background-color: #ffffff; border-radius: 10px; padding: 12px; margin-top: 14px; border: 1px solid #bfdbfe; font-size: 13px; color: #1e293b; text-align: left;">
                <div style="margin-bottom: 6px;">
                  <strong style="color: #0B2540;">🔗 Meet Link:</strong> 
                  <a href="${meetingLink}" style="color: #1D79C5; word-break: break-all; text-decoration: underline;">${meetingLink}</a>
                </div>
                <div style="margin-bottom: 6px;">
                  <strong style="color: #0B2540;">⏰ Scheduled Time Slot:</strong> <span style="color: #0284c7; font-weight: 700;">${scheduledTime}</span>
                </div>
                <div>
                  <strong style="color: #0B2540;">📆 Date:</strong> ${scheduledDate}
                </div>
              </div>
            </div>

            <!-- Summary Details -->
            <h4 style="color: #0B2540; font-size: 15px; margin: 24px 0 12px 0; border-bottom: 1px solid #e2e8f0; padding-bottom: 8px;">
              📋 Your Submission Summary
            </h4>
            <table style="width: 100%; border-collapse: collapse; font-size: 13px; color: #334155;">
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px 0; color: #64748b; width: 40%;">Primary Service:</td>
                <td style="padding: 8px 0; font-weight: 700; color: #0B2540;">${serviceName}</td>
              </tr>
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px 0; color: #64748b;">Solution:</td>
                <td style="padding: 8px 0; font-weight: 700; color: #0B2540;">${solutionName}</td>
              </tr>
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px 0; color: #64748b;">Support Mode:</td>
                <td style="padding: 8px 0; font-weight: 600;">${data.supportType || 'Remote support'}</td>
              </tr>
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px 0; color: #64748b;">Preferred Contact:</td>
                <td style="padding: 8px 0; font-weight: 600;">${data.contactMethod || 'Phone Call'} (${data.phoneCountryCode || '+91'} ${data.phoneNumber || ''})</td>
              </tr>
              ${data.applicationDescription ? `
              <tr>
                <td style="padding: 8px 0; color: #64748b; vertical-align: top;">Requirement:</td>
                <td style="padding: 8px 0; font-style: italic; color: #475569;">"${data.applicationDescription}"</td>
              </tr>
              ` : ''}
            </table>

            <div style="background-color: #f8fafc; border-radius: 12px; padding: 14px 18px; margin-top: 24px; border: 1px solid #e2e8f0;">
              <p style="color: #475569; font-size: 13px; line-height: 1.5; margin: 0;">
                💬 <strong>What happens next?</strong> Our technical team will review your application specifications and join the Google Meet room with you at your chosen time slot. If you have any urgent queries, contact us at <strong>+91-704-308-4455</strong>.
              </p>
            </div>
          </div>

          <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 16px 24px; text-align: center; font-size: 12px; color: #94a3b8;">
            &copy; ${new Date().getFullYear()} Vest Solutions. All rights reserved.
          </div>
        </div>
      `,
    };

    await this.sendMailWithFallback(mailOptions, 'User Booking Confirmation Email');
  }

  /**
   * Admin Notification Email:
   * Sent to configured ADMIN_EMAIL with complete client details and technical requirements.
   * When `meetingLink` is omitted, sends an immediate Review-Stage Lead Alert (triggered when clicking Review & Submit).
   * When `meetingLink` is provided, sends the Confirmed Meeting Alert (triggered on final Submit).
   */
  async sendBookingNotificationToAdmin(data: any, meetingLink?: string) {
    const adminEmail = this.getAdminRecipient();
    const clientName = data.clientName || data.name || 'New Client';
    const company = data.companyName || 'Not specified';
    const scheduledTime = data.bestTimeToContact || 'Morning (9:00 AM - 12:00 PM IST)';
    const scheduledDate = new Date().toLocaleDateString('en-IN', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    const subCategoriesList = Array.isArray(data.subCategories) && data.subCategories.length > 0
      ? data.subCategories.join(', ')
      : 'None';

    const hasMeeting = Boolean(meetingLink && meetingLink.trim());
    const subject = hasMeeting
      ? `🚨 New Enquiry: ${clientName} (${company}) - Meeting Scheduled!`
      : `📋 New Enquiry Ready for Review: ${clientName} (${company})`;
    const headerTitle = hasMeeting
      ? '🚨 NEW CLIENT REQUIREMENT &amp; MEETING SCHEDULED'
      : '📋 NEW CLIENT REQUIREMENT (REVIEW STAGE)';

    const topStatusBox = hasMeeting
      ? `
            <!-- Meeting Box for Admin -->
            <div style="background: #FFF7ED; border: 2px solid #F2670E; border-radius: 14px; padding: 20px; margin-bottom: 24px;">
              <div style="font-size: 12px; font-weight: 800; color: #C2410C; text-transform: uppercase; margin-bottom: 6px;">
                ASSIGNED GOOGLE MEET LINK FOR THIS CLIENT
              </div>
              <div style="font-size: 16px; font-weight: bold; margin-bottom: 12px;">
                <a href="${meetingLink}" target="_blank" style="color: #1D79C5; text-decoration: underline; word-break: break-all;">${meetingLink}</a>
              </div>
              <div style="font-size: 13px; color: #7c2d12; line-height: 1.5;">
                ⏰ <strong>Client Preferred Time:</strong> <span style="font-weight: 700; color: #0B2540;">${scheduledTime}</span><br />
                📆 <strong>Date:</strong> ${scheduledDate}<br />
                <em>(The client has also received this exact Google Meet link in their confirmation email)</em>
              </div>
              <div style="margin-top: 14px;">
                <a href="${meetingLink}" target="_blank" style="display: inline-block; background-color: #F2670E; color: #ffffff; text-decoration: none; padding: 10px 24px; border-radius: 8px; font-weight: bold; font-size: 13px;">
                  Open Google Meet Room
                </a>
              </div>
            </div>
        `
      : `
            <div style="background: #EFF6FF; border: 2px solid #1D79C5; border-radius: 14px; padding: 18px 20px; margin-bottom: 24px;">
              <div style="font-size: 12px; font-weight: 800; color: #1D79C5; text-transform: uppercase; margin-bottom: 6px;">
                CLIENT PROCEEDED TO REVIEW &amp; SUBMIT STEP
              </div>
              <div style="font-size: 13px; color: #0B2540; line-height: 1.5;">
                The client just completed Step 3 and moved to the <strong>Review &amp; Submit</strong> screen. A Google Meet link and confirmation email will be issued as soon as they click final <strong>Confirm &amp; Schedule Meeting</strong>.
              </div>
            </div>
        `;

    const mailOptions = {
      from: this.getSenderAddress(),
      to: adminEmail,
      ...(data.email ? { replyTo: data.email } : {}),
      subject,
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 680px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.06);">
          <div style="background-color: #0B2540; padding: 24px 28px;">
            <h2 style="color: #ffffff; margin: 0; font-size: 19px; font-weight: 800;">${headerTitle}</h2>
            <p style="color: #94a3b8; font-size: 13px; margin: 4px 0 0 0;">Received: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</p>
          </div>

          <div style="padding: 28px;">
            ${topStatusBox}

            <!-- Client Info Table -->
            <h3 style="color: #0B2540; font-size: 16px; margin: 0 0 12px 0; border-bottom: 2px solid #e2e8f0; padding-bottom: 6px;">
              👤 Client Contact Information
            </h3>
            <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 24px;">
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px; color: #64748b; width: 35%;">Client Name:</td>
                <td style="padding: 8px; font-weight: bold; color: #0B2540;">${clientName}</td>
              </tr>
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px; color: #64748b;">Email Address:</td>
                <td style="padding: 8px; font-weight: bold;"><a href="mailto:${data.email}" style="color: #1D79C5;">${data.email || 'N/A'}</a></td>
              </tr>
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px; color: #64748b;">Phone:</td>
                <td style="padding: 8px; font-weight: bold;"><a href="tel:${data.phoneCountryCode || ''}${data.phoneNumber || ''}" style="color: #1D79C5;">${data.phoneCountryCode || ''} ${data.phoneNumber || 'N/A'}</a></td>
              </tr>
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px; color: #64748b;">Company &amp; Designation:</td>
                <td style="padding: 8px; color: #0B2540;">${company} ${data.designation ? `(${data.designation})` : ''}</td>
              </tr>
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px; color: #64748b;">Location:</td>
                <td style="padding: 8px; color: #0B2540;">${data.city || 'N/A'}, ${data.country || 'India'}</td>
              </tr>
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px; color: #64748b;">Preferred Contact:</td>
                <td style="padding: 8px; font-weight: 700; color: #0B2540;">${data.contactMethod || 'Phone Call'} (Time: ${scheduledTime})</td>
              </tr>
              <tr>
                <td style="padding: 8px; color: #64748b;">Support Mode:</td>
                <td style="padding: 8px; font-weight: 600; color: #0B2540;">${data.supportType || 'Remote support'}</td>
              </tr>
            </table>

            <!-- Technical Specifications Table -->
            <h3 style="color: #0B2540; font-size: 16px; margin: 0 0 12px 0; border-bottom: 2px solid #e2e8f0; padding-bottom: 6px;">
              🛠️ Technical Requirements
            </h3>
            <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 20px;">
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px; color: #64748b; width: 35%;">Service Category:</td>
                <td style="padding: 8px; font-weight: bold; color: #0B2540;">${data.primaryService || 'N/A'}</td>
              </tr>
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px; color: #64748b;">Industry / Domain:</td>
                <td style="padding: 8px; color: #0B2540;">${data.industryDomain || 'N/A'} ${data.customIndustry ? `(${data.customIndustry})` : ''}</td>
              </tr>
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px; color: #64748b;">Solution:</td>
                <td style="padding: 8px; font-weight: bold; color: #0B2540;">${data.solution || 'N/A'} ${data.customSolution ? `(${data.customSolution})` : ''}</td>
              </tr>
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px; color: #64748b;">Subcategories:</td>
                <td style="padding: 8px; color: #0B2540;">${subCategoriesList}</td>
              </tr>
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px; color: #64748b;">Project Type &amp; Priority:</td>
                <td style="padding: 8px; color: #0B2540;">${data.projectType || 'Standard'} | Priority: ${data.projectPriority || 'Standard'}</td>
              </tr>
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px; color: #64748b;">Developer Staffing:</td>
                <td style="padding: 8px; font-weight: 600; color: #0B2540;">${data.developerLevel || 'Standard'} (Count: ${data.developerCount || 1})</td>
              </tr>
              ${data.plcPlatform ? `
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px; color: #64748b;">PLC System:</td>
                <td style="padding: 8px; color: #0B2540;">${data.plcPlatform} | Ver: ${data.plcSoftwareVersion || 'N/A'} | I/O: ${data.plcIoCount || 'N/A'} | Status: ${data.plcProjectStatus || 'N/A'}</td>
              </tr>
              ` : ''}
              ${data.equipmentSystemName ? `
              <tr style="border-bottom: 1px solid #f1f5f9;">
                <td style="padding: 8px; color: #64748b;">LabVIEW / Hardware:</td>
                <td style="padding: 8px; color: #0B2540;">${data.equipmentSystemName} (${data.modelPartNumber || 'N/A'})</td>
              </tr>
              ` : ''}
            </table>

            <!-- Description -->
            <h3 style="color: #0B2540; font-size: 15px; margin: 0 0 8px 0;">📝 Application / Requirement Description:</h3>
            <div style="background-color: #f8fafc; border-left: 4px solid #1D79C5; padding: 14px 18px; font-size: 14px; line-height: 1.6; color: #1e293b; border-radius: 0 8px 8px 0;">
              ${data.applicationDescription || 'No description provided'}
            </div>
          </div>

          <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 16px 28px; text-align: center; font-size: 12px; color: #94a3b8;">
            Internal Notification for Vest Solutions Engineering Lead &bull; Target Admin: ${adminEmail}
          </div>
        </div>
      `,
    };

    await this.sendMailWithFallback(mailOptions, 'Admin Booking Notification Email');
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async sendConsultationNotificationToAdmin(consultation: {
    referenceId: string;
    productId: string;
    productName: string;
    productType?: string | null;
    productCategory?: string | null;
    productDescription?: string | null;
    name: string;
    companyName: string;
    email: string;
    phoneCountryCode: string;
    phone: string;
    designation?: string | null;
    location?: string | null;
    requirements?: string | null;
  }) {
    const adminEmail =
      process.env.CONSULTATION_TO_EMAIL || this.getAdminRecipient();
    const fullPhone = `${consultation.phoneCountryCode || '+91'} ${consultation.phone}`.trim();
    const designation = consultation.designation?.trim() || 'Not specified';
    const location = consultation.location?.trim() || 'Not specified';
    const requirements =
      consultation.requirements?.trim() || 'No additional technical notes provided.';

    const mailOptions = {
      from: this.getSenderAddress(),
      to: adminEmail,
      replyTo: consultation.email,
      subject: `[${consultation.referenceId}] Technical Consultation: ${consultation.productName} — ${consultation.companyName}`,
      text: [
        `Reference ID: ${consultation.referenceId}`,
        `Selected Product: ${consultation.productName}${consultation.productType ? ` (${consultation.productType})` : ''}`,
        `Category: ${consultation.productCategory || 'N/A'}`,
        `Product Description: ${consultation.productDescription || 'N/A'}`,
        '',
        `Name: ${consultation.name}`,
        `Company Name: ${consultation.companyName}`,
        `Designation: ${designation}`,
        `Email: ${consultation.email}`,
        `Phone: ${fullPhone}`,
        `Location: ${location}`,
        '',
        'Technical Requirements & Notes:',
        requirements,
      ].join('\n'),
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; color: #0B2340; padding: 24px; max-width: 640px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0;">
          <div style="height: 4px; background: #E7651A; margin: -24px -24px 20px -24px;"></div>
          <p style="font-size: 12px; font-weight: bold; letter-spacing: 1px; color: #E7651A; text-transform: uppercase; margin: 0 0 8px;">
            Technical Consultation Request &middot; ${this.escapeHtml(consultation.referenceId)}
          </p>
          <h2 style="margin: 0 0 16px; font-size: 22px; color: #0B2340;">${this.escapeHtml(consultation.productName)}</h2>
          <div style="background: #F4F6F9; border-left: 4px solid #E7651A; padding: 12px 16px; margin-bottom: 20px;">
            <div style="font-size: 12px; font-weight: bold; color: #536578; margin-bottom: 4px;">
              ${this.escapeHtml(consultation.productCategory || 'Product')}${consultation.productType ? ` &middot; ${this.escapeHtml(consultation.productType)}` : ''}
            </div>
            <div style="font-size: 13px; color: #0B2340; line-height: 1.5;">
              ${this.escapeHtml(consultation.productDescription || 'N/A')}
            </div>
          </div>
          <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
            <tr><td style="padding: 6px 0; font-weight: bold; width: 170px;">Name:</td><td>${this.escapeHtml(consultation.name)}</td></tr>
            <tr><td style="padding: 6px 0; font-weight: bold;">Company:</td><td>${this.escapeHtml(consultation.companyName)}</td></tr>
            <tr><td style="padding: 6px 0; font-weight: bold;">Designation:</td><td>${this.escapeHtml(designation)}</td></tr>
            <tr><td style="padding: 6px 0; font-weight: bold;">Email:</td><td><a href="mailto:${this.escapeHtml(consultation.email)}" style="color: #1D79C5;">${this.escapeHtml(consultation.email)}</a></td></tr>
            <tr><td style="padding: 6px 0; font-weight: bold;">Phone:</td><td>${this.escapeHtml(fullPhone)}</td></tr>
            <tr><td style="padding: 6px 0; font-weight: bold;">Location:</td><td>${this.escapeHtml(location)}</td></tr>
          </table>
          <div style="margin-top: 18px; padding-top: 14px; border-top: 1px solid #E2E8F0;">
            <p style="margin: 0 0 6px; font-weight: bold; font-size: 13px;">Technical Requirements &amp; Notes:</p>
            <p style="margin: 0; font-size: 14px; line-height: 1.6; white-space: pre-wrap;">${this.escapeHtml(requirements)}</p>
          </div>
        </div>
      `,
    };

    return this.sendMailWithFallback(mailOptions, 'Product Consultation Admin Email');
  }

  async sendConsultationConfirmationToUser(consultation: {
    referenceId: string;
    productName: string;
    name: string;
    companyName: string;
    email: string;
    phoneCountryCode: string;
    phone: string;
  }) {
    const fullPhone = `${consultation.phoneCountryCode || '+91'} ${consultation.phone}`.trim();
    const mailOptions = {
      from: this.getSenderAddress(),
      to: consultation.email,
      replyTo: process.env.SUPPORT_EMAIL || 'info@vestinnovations.com',
      subject: `[${consultation.referenceId}] Technical Enquiry Received — ${consultation.productName}`,
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; color: #0B2340; padding: 24px; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0;">
          <div style="height: 4px; background: #E7651A; margin: -24px -24px 20px -24px;"></div>
          <p style="font-size: 11px; font-weight: bold; letter-spacing: 1px; color: #E7651A; text-transform: uppercase; margin: 0 0 8px;">
            VEST Innovation &middot; Technical Consultation
          </p>
          <h2 style="margin: 0 0 12px; font-size: 20px; color: #0B2340;">Enquiry Confirmed (${this.escapeHtml(consultation.referenceId)})</h2>
          <p style="font-size: 14px; line-height: 1.6; color: #475569;">
            Dear <strong>${this.escapeHtml(consultation.name)}</strong>, thank you for submitting your technical enquiry for <strong>${this.escapeHtml(consultation.productName)}</strong>. Our engineering specialist will connect with you shortly.
          </p>
          <div style="background: #F8FAFC; border: 1px solid #E2E8F0; padding: 14px 16px; margin: 18px 0; font-size: 13px;">
            <div><strong>Reference ID:</strong> ${this.escapeHtml(consultation.referenceId)}</div>
            <div style="margin-top: 4px;"><strong>Selected Product:</strong> ${this.escapeHtml(consultation.productName)}</div>
            <div style="margin-top: 4px;"><strong>Company:</strong> ${this.escapeHtml(consultation.companyName)}</div>
            <div style="margin-top: 4px;"><strong>Phone:</strong> ${this.escapeHtml(fullPhone)}</div>
          </div>
          <p style="font-size: 12px; color: #94a3b8; margin-top: 20px;">
            &copy; ${new Date().getFullYear()} VEST Innovations Private Limited. All rights reserved.
          </p>
        </div>
      `,
    };

    return this.sendMailWithFallback(mailOptions, 'Product Consultation User Confirmation Email');
  }
}

export const emailService = new EmailService();
