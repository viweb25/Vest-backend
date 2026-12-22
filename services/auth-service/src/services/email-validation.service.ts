import { promises as dns, MxRecord } from 'dns';
import { domainToASCII } from 'url';
import { ValidationError } from '../utils/errors';

export type EmailValidationReason =
  | 'VALID'
  | 'EMPTY'
  | 'INVALID_SYNTAX'
  | 'RESERVED_DOMAIN'
  | 'TYPO_DOMAIN'
  | 'DISPOSABLE_DOMAIN'
  | 'DOMAIN_NOT_FOUND'
  | 'NO_MX_RECORDS'
  | 'DNS_TIMEOUT';

export interface EmailValidationResult {
  valid: boolean;
  normalizedEmail: string;
  domain: string;
  mxValid: boolean;
  mxHostCount: number;
  suggestedEmail: string | null;
  reason: EmailValidationReason;
  message: string;
}

const MAX_EMAIL_LENGTH = 254;
const MAX_LOCAL_LENGTH = 64;
const DNS_TIMEOUT_MS = 3500;
const DNS_CACHE_TTL_MS = 10 * 60 * 1000;

/**
 * Common consumer/provider domain typos -> corrected domain.
 * Legitimate domains are never allowlisted; any valid domain with real MX records is accepted.
 */
const COMMON_DOMAIN_TYPOS: Record<string, string> = {
  // Gmail
  'gmial.com': 'gmail.com',
  'gmal.com': 'gmail.com',
  'gmaill.com': 'gmail.com',
  'gamil.com': 'gmail.com',
  'gnail.com': 'gmail.com',
  'gmali.com': 'gmail.com',
  'gmeil.com': 'gmail.com',
  'gmai.com': 'gmail.com',
  'gmail.co': 'gmail.com',
  'gmail.cm': 'gmail.com',
  'gmail.con': 'gmail.com',
  'gmail.om': 'gmail.com',
  'gmail.cpm': 'gmail.com',
  'gmail.comm': 'gmail.com',
  'g-mail.com': 'gmail.com',
  // Googlemail
  'googlemal.com': 'googlemail.com',
  'googlemial.com': 'googlemail.com',
  // Outlook / Hotmail / Live
  'outlok.com': 'outlook.com',
  'outllok.com': 'outlook.com',
  'outloo.com': 'outlook.com',
  'oulook.com': 'outlook.com',
  'outlook.co': 'outlook.com',
  'outlook.cm': 'outlook.com',
  'outlook.con': 'outlook.com',
  'hotmial.com': 'hotmail.com',
  'hotmal.com': 'hotmail.com',
  'hotmai.com': 'hotmail.com',
  'hotmaill.com': 'hotmail.com',
  'hotmeil.com': 'hotmail.com',
  'hotmail.co': 'hotmail.com',
  'hotmail.cm': 'hotmail.com',
  'hotmail.con': 'hotmail.com',
  'live.cm': 'live.com',
  'live.con': 'live.com',
  // Yahoo
  'yaho.com': 'yahoo.com',
  'yahooo.com': 'yahoo.com',
  'yhoo.com': 'yahoo.com',
  'yahho.com': 'yahoo.com',
  'yhaoo.com': 'yahoo.com',
  'yahoo.cm': 'yahoo.com',
  'yahoo.con': 'yahoo.com',
  'yahoo.co': 'yahoo.com',
  // iCloud
  'icoud.com': 'icloud.com',
  'icluod.com': 'icloud.com',
  'iclod.com': 'icloud.com',
  'icloud.co': 'icloud.com',
  'icloud.con': 'icloud.com',
  // Proton
  'protonmal.com': 'protonmail.com',
  'protonmai.com': 'protonmail.com',
  'protonmial.com': 'protonmail.com',
  'proton.cm': 'proton.me',
  // Zoho
  'zohomail.co': 'zohomail.com',
  'zoho.cm': 'zoho.com',
  'zohomal.com': 'zohomail.com',
};

/**
 * Known disposable / temporary inbox providers (blocked including subdomains).
 */
const DISPOSABLE_EMAIL_DOMAINS = new Set<string>([
  '10minutemail.com',
  '10minutemail.net',
  '10minutemail.org',
  '10minmail.com',
  '20minutemail.com',
  '33mail.com',
  'amilegit.com',
  'ano-mail.net',
  'binkmail.com',
  'bobmail.info',
  'bofthew.com',
  'brefmail.com',
  'bsnow.net',
  'bugmenot.com',
  'burnermail.io',
  'byom.de',
  'chammy.info',
  'crazymailing.com',
  'curryworld.de',
  'deadaddress.com',
  'despam.it',
  'discard.email',
  'discardmail.com',
  'discardmail.de',
  'disposable-email.ml',
  'disposableaddress.com',
  'disposableemailaddresses.com',
  'disposableinbox.com',
  'dispostable.com',
  'dodgeit.com',
  'dodgit.com',
  'dontreg.com',
  'dontsendmespam.de',
  'dropmail.me',
  'dump-email.info',
  'e4ward.com',
  'email60.com',
  'emailfake.com',
  'emailigo.de',
  'emailinfive.com',
  'emailmiser.com',
  'emailondeck.com',
  'emailsensei.com',
  'emailtemporario.com.br',
  'emailthe.net',
  'emailwarden.com',
  'fakemail.fr',
  'fakeinbox.com',
  'fakeinformation.com',
  'fastacura.com',
  'filzmail.com',
  'fakedemail.com',
  'garbagemail.org',
  'getairmail.com',
  'getnada.com',
  'getonemail.com',
  'gishpuppy.com',
  'grr.la',
  'guerrillamail.biz',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.info',
  'guerrillamail.net',
  'guerrillamail.org',
  'guerrillamailblock.com',
  'harakirimail.com',
  'hatespam.org',
  'hidemail.de',
  'hulapla.de',
  'incognitomail.org',
  'inboxbear.com',
  'instant-mail.de',
  'ipoo.org',
  'irish2me.com',
  'jetable.org',
  'kasmail.com',
  'killmail.com',
  'klassmaster.com',
  'klzlk.com',
  'kurzepost.de',
  'lhsdv.com',
  'lifebyfood.com',
  'link2mail.net',
  'litedrop.com',
  'luxusmail.org',
  'mail-temporaire.fr',
  'mail4trash.com',
  'mailbidon.com',
  'mailcatch.com',
  'maildrop.cc',
  'maileater.com',
  'mailexpire.com',
  'mailforspam.com',
  'mailfreeonline.com',
  'mailin8r.com',
  'mailinater.com',
  'mailinator.com',
  'mailinator.net',
  'mailinator.org',
  'mailinator2.com',
  'mailincubator.com',
  'mailismagic.com',
  'mailmetrash.com',
  'mailmoat.com',
  'mailnesia.com',
  'mailnull.com',
  'mailshell.com',
  'mailsiphon.com',
  'mailtrash.net',
  'mailzilla.com',
  'makemetheking.com',
  'messagebeamer.de',
  'mintemail.com',
  'moakt.cc',
  'moakt.co',
  'moakt.com',
  'moburl.com',
  'mohmal.com',
  'mt2014.com',
  'mt2015.com',
  'muellmail.com',
  'mycleaninbox.net',
  'mytemp.email',
  'mytrashmail.com',
  'nada.email',
  'neomailbox.com',
  'nepwk.com',
  'nervmich.net',
  'nervtmich.net',
  'netmails.net',
  'netzidiot.de',
  'neverbox.com',
  'no-spam.ws',
  'nobulk.com',
  'noclickemail.com',
  'nogmailspam.info',
  'nomail.xl.cx',
  'nomail2me.com',
  'nospam4.us',
  'nospamfor.us',
  'nowmymail.com',
  'objectmail.com',
  'obobbo.com',
  'oneoffemail.com',
  'onewaymail.com',
  'ordinaryamerican.net',
  'owlpic.com',
  'pjjkp.com',
  'pokemail.net',
  'politikerclub.de',
  'pookmail.com',
  'privymail.de',
  'proxymail.eu',
  'punkass.com',
  'putthisinyourspamdatabase.com',
  'quickinbox.com',
  'rcpt.at',
  'reallymymail.com',
  'recode.me',
  'regbypass.com',
  'rmqkr.net',
  'rtrtr.com',
  's0ny.net',
  'safe-mail.net',
  'safetymail.info',
  'sandelf.de',
  'saynotospams.com',
  'selfdestructingmail.com',
  'sharklasers.com',
  'shiftmail.com',
  'shitmail.me',
  'shortmail.net',
  'sibmail.com',
  'skeefmail.com',
  'slaskpost.se',
  'slopsbox.com',
  'smellfear.com',
  'snakemail.com',
  'sneakemail.com',
  'soodonims.com',
  'spam.la',
  'spam4.me',
  'spamavert.com',
  'spambob.net',
  'spambog.com',
  'spambog.de',
  'spambog.ru',
  'spambox.us',
  'spamcero.com',
  'spamday.com',
  'spamex.com',
  'spamfree24.org',
  'spamgourmet.com',
  'spamherelots.com',
  'spamhereplease.com',
  'spamhole.com',
  'spamify.com',
  'spaml.com',
  'spammotel.com',
  'spamobox.com',
  'spamspot.com',
  'spamthis.co.uk',
  'spamtrail.com',
  'supergreatmail.com',
  'supermailer.jp',
  'suremail.info',
  'teleworm.us',
  'temp-mail.de',
  'temp-mail.io',
  'temp-mail.org',
  'temp-mail.ru',
  'tempail.com',
  'tempalias.com',
  'tempe-mail.com',
  'tempemail.biz',
  'tempemail.co.za',
  'tempemail.com',
  'tempemail.net',
  'tempinbox.com',
  'tempmail.com',
  'tempmail.de',
  'tempmail.eu',
  'tempmail.net',
  'tempmail.org',
  'tempmail2.com',
  'tempmailer.com',
  'tempmailo.com',
  'tempmails.cf',
  'tempr.email',
  'thankyou2010.com',
  'thisisnotmyrealemail.com',
  'throwawayemailaddress.com',
  'throwawaymail.com',
  'tilien.com',
  'tmail.ws',
  'tmailinator.com',
  'tmpmail.net',
  'tmpmail.org',
  'tradermail.info',
  'trash-mail.at',
  'trash-mail.com',
  'trash-mail.de',
  'trash2009.com',
  'trashdevil.com',
  'trashmail.at',
  'trashmail.com',
  'trashmail.de',
  'trashmail.me',
  'trashmail.net',
  'trashmail.org',
  'trashmailer.com',
  'trashymail.com',
  'trillianpro.com',
  'twinmail.de',
  'tyldd.com',
  'uggsrock.com',
  'upliftnow.com',
  'uplipht.com',
  'venompen.com',
  'veryrealemail.com',
  'viditag.com',
  'viewcastmedia.com',
  'webm4il.info',
  'wegwerfadresse.de',
  'wegwerfemail.de',
  'wegwerfmail.de',
  'wegwerfmail.net',
  'wegwerfmail.org',
  'wetrainbayarea.com',
  'wh4f.org',
  'whyspam.me',
  'willselfdestruct.com',
  'winemaven.info',
  'wronghead.com',
  'wuzupmail.net',
  'xagloo.com',
  'xemaps.com',
  'xents.com',
  'xmaily.com',
  'xoxy.net',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
  'ypmail.webarnak.fr.eu.org',
  'yuurok.com',
  'zehnminutenmail.de',
  'zippymail.info',
  'zoemail.org',
]);

const RESERVED_DOMAINS = new Set<string>([
  'localhost',
  'example.com',
  'example.net',
  'example.org',
  'test.com',
  'invalid',
]);

const RESERVED_TLDS = new Set<string>(['local', 'internal', 'localhost', 'invalid', 'test', 'arpa', 'lan', 'home']);

interface CachedMxLookup {
  status: 'valid' | 'not_found' | 'no_mx';
  mxHostCount: number;
  expiresAt: number;
}

const mxCache = new Map<string, CachedMxLookup>();

const LOCAL_PART_RE = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const VALID_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export class EmailValidationService {
  /**
   * Perform RFC-aware syntax check + ASCII normalization for internationalized domains.
   */
  parseAndCheckSyntax(rawEmail: string): {
    valid: boolean;
    normalizedEmail: string;
    localPart: string;
    domain: string;
    asciiDomain: string;
  } {
    const trimmed = String(rawEmail || '').trim();
    if (!trimmed || trimmed.length > MAX_EMAIL_LENGTH || /\s/.test(trimmed)) {
      return { valid: false, normalizedEmail: trimmed.toLowerCase(), localPart: '', domain: '', asciiDomain: '' };
    }

    const atParts = trimmed.split('@');
    if (atParts.length !== 2) {
      return { valid: false, normalizedEmail: trimmed.toLowerCase(), localPart: '', domain: '', asciiDomain: '' };
    }

    const [localPart, rawDomain] = atParts;
    if (
      !localPart ||
      !rawDomain ||
      localPart.length > MAX_LOCAL_LENGTH ||
      localPart.startsWith('.') ||
      localPart.endsWith('.') ||
      localPart.includes('..') ||
      !LOCAL_PART_RE.test(localPart)
    ) {
      return { valid: false, normalizedEmail: trimmed.toLowerCase(), localPart, domain: rawDomain.toLowerCase(), asciiDomain: '' };
    }

    const cleanDomain = rawDomain.toLowerCase().replace(/\.+$/, '');
    const asciiDomain = domainToASCII(cleanDomain).toLowerCase();
    if (!asciiDomain || asciiDomain.length > 253 || asciiDomain.includes('..')) {
      return { valid: false, normalizedEmail: `${localPart}@${cleanDomain}`, localPart, domain: cleanDomain, asciiDomain: '' };
    }

    const labels = asciiDomain.split('.');
    const tld = labels[labels.length - 1] || '';
    if (
      labels.length < 2 ||
      tld.length < 2 ||
      !/^[a-z]{2,}$/i.test(tld) && !tld.startsWith('xn--') ||
      labels.some((label) => !DOMAIN_LABEL_RE.test(label))
    ) {
      return { valid: false, normalizedEmail: `${localPart}@${asciiDomain}`, localPart, domain: cleanDomain, asciiDomain };
    }

    return {
      valid: true,
      normalizedEmail: `${localPart}@${asciiDomain}`,
      localPart,
      domain: cleanDomain,
      asciiDomain,
    };
  }

  isDisposableDomain(asciiDomain: string): boolean {
    const clean = asciiDomain.toLowerCase();
    if (DISPOSABLE_EMAIL_DOMAINS.has(clean)) {
      return true;
    }
    const parts = clean.split('.');
    for (let i = 1; i < parts.length - 1; i++) {
      const parent = parts.slice(i).join('.');
      if (DISPOSABLE_EMAIL_DOMAINS.has(parent)) {
        return true;
      }
    }
    return false;
  }

  isReservedDomain(asciiDomain: string): boolean {
    const clean = asciiDomain.toLowerCase();
    if (RESERVED_DOMAINS.has(clean)) {
      return true;
    }
    const tld = clean.split('.').pop() || '';
    return RESERVED_TLDS.has(tld);
  }

  getSuggestedDomain(asciiDomain: string): string | null {
    return COMMON_DOMAIN_TYPOS[asciiDomain.toLowerCase()] || null;
  }

  isValidMxRecordList(records: MxRecord[] | undefined | null): MxRecord[] {
    if (!Array.isArray(records)) return [];
    return records.filter((rec) => {
      const exchange = (rec?.exchange || '').trim().replace(/\.+$/, '');
      if (!exchange || exchange === 'localhost') return false;
      if (!VALID_HOSTNAME_RE.test(exchange)) return false;
      return typeof rec.priority === 'number' && Number.isFinite(rec.priority) && rec.priority >= 0;
    });
  }

  /**
   * Look up MX records for a domain with timeout and short-lived caching.
   */
  async resolveMxRecords(asciiDomain: string): Promise<{ status: 'valid' | 'not_found' | 'no_mx' | 'timeout'; mxHostCount: number }> {
    const now = Date.now();
    const cached = mxCache.get(asciiDomain);
    if (cached && cached.expiresAt > now) {
      return { status: cached.status, mxHostCount: cached.mxHostCount };
    }

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      const records = await Promise.race<MxRecord[]>([
        dns.resolveMx(asciiDomain),
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            const err: any = new Error('DNS MX lookup timed out');
            err.code = 'ETIMEOUT';
            reject(err);
          }, DNS_TIMEOUT_MS);
        }),
      ]);

      const validRecords = this.isValidMxRecordList(records);
      if (validRecords.length === 0) {
        mxCache.set(asciiDomain, { status: 'no_mx', mxHostCount: 0, expiresAt: now + DNS_CACHE_TTL_MS });
        return { status: 'no_mx', mxHostCount: 0 };
      }

      mxCache.set(asciiDomain, {
        status: 'valid',
        mxHostCount: validRecords.length,
        expiresAt: now + DNS_CACHE_TTL_MS,
      });
      return { status: 'valid', mxHostCount: validRecords.length };
    } catch (err: any) {
      const code = String(err?.code || '').toUpperCase();
      if (code === 'ENOTFOUND' || code === 'NXDOMAIN') {
        mxCache.set(asciiDomain, { status: 'not_found', mxHostCount: 0, expiresAt: now + DNS_CACHE_TTL_MS });
        return { status: 'not_found', mxHostCount: 0 };
      }
      if (code === 'ENODATA') {
        mxCache.set(asciiDomain, { status: 'no_mx', mxHostCount: 0, expiresAt: now + DNS_CACHE_TTL_MS });
        return { status: 'no_mx', mxHostCount: 0 };
      }
      return { status: 'timeout', mxHostCount: 0 };
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  }

  /**
   * Full validation pipeline:
   * 1. Syntax & normalization
   * 2. Common provider typo detection
   * 3. Reserved/non-routable domain check
   * 4. Disposable/temporary domain check
   * 5. Live DNS MX record lookup
   */
  async validateEmail(rawEmail: string): Promise<EmailValidationResult> {
    const trimmed = String(rawEmail || '').trim();
    if (!trimmed) {
      return {
        valid: false,
        normalizedEmail: '',
        domain: '',
        mxValid: false,
        mxHostCount: 0,
        suggestedEmail: null,
        reason: 'EMPTY',
        message: 'Email address is required.',
      };
    }

    const parsed = this.parseAndCheckSyntax(trimmed);
    if (!parsed.valid) {
      return {
        valid: false,
        normalizedEmail: parsed.normalizedEmail,
        domain: parsed.asciiDomain || parsed.domain,
        mxValid: false,
        mxHostCount: 0,
        suggestedEmail: null,
        reason: 'INVALID_SYNTAX',
        message: 'Please enter a valid email address (e.g. name@company.com).',
      };
    }

    const suggestedDomain = this.getSuggestedDomain(parsed.asciiDomain);
    if (suggestedDomain) {
      const suggestedEmail = `${parsed.localPart}@${suggestedDomain}`;
      return {
        valid: false,
        normalizedEmail: parsed.normalizedEmail,
        domain: parsed.asciiDomain,
        mxValid: false,
        mxHostCount: 0,
        suggestedEmail,
        reason: 'TYPO_DOMAIN',
        message: `Possible spelling mistake in domain "${parsed.asciiDomain}". Did you mean ${suggestedEmail}?`,
      };
    }

    if (this.isReservedDomain(parsed.asciiDomain)) {
      return {
        valid: false,
        normalizedEmail: parsed.normalizedEmail,
        domain: parsed.asciiDomain,
        mxValid: false,
        mxHostCount: 0,
        suggestedEmail: null,
        reason: 'RESERVED_DOMAIN',
        message: 'This email domain is reserved or invalid. Please use a real email address.',
      };
    }

    if (this.isDisposableDomain(parsed.asciiDomain)) {
      return {
        valid: false,
        normalizedEmail: parsed.normalizedEmail,
        domain: parsed.asciiDomain,
        mxValid: false,
        mxHostCount: 0,
        suggestedEmail: null,
        reason: 'DISPOSABLE_DOMAIN',
        message: 'Temporary or disposable email addresses are not accepted. Please enter your permanent business or personal email.',
      };
    }

    const mxResult = await this.resolveMxRecords(parsed.asciiDomain);
    if (mxResult.status === 'not_found') {
      return {
        valid: false,
        normalizedEmail: parsed.normalizedEmail,
        domain: parsed.asciiDomain,
        mxValid: false,
        mxHostCount: 0,
        suggestedEmail: null,
        reason: 'DOMAIN_NOT_FOUND',
        message: `The domain "${parsed.asciiDomain}" does not exist. Please check your email address.`,
      };
    }

    if (mxResult.status === 'no_mx') {
      return {
        valid: false,
        normalizedEmail: parsed.normalizedEmail,
        domain: parsed.asciiDomain,
        mxValid: false,
        mxHostCount: 0,
        suggestedEmail: null,
        reason: 'NO_MX_RECORDS',
        message: `The domain "${parsed.asciiDomain}" does not have valid mail server (MX) records to receive emails.`,
      };
    }

    if (mxResult.status === 'timeout') {
      return {
        valid: false,
        normalizedEmail: parsed.normalizedEmail,
        domain: parsed.asciiDomain,
        mxValid: false,
        mxHostCount: 0,
        suggestedEmail: null,
        reason: 'DNS_TIMEOUT',
        message: 'Unable to verify email domain DNS records right now. Please check your spelling and try again.',
      };
    }

    return {
      valid: true,
      normalizedEmail: parsed.normalizedEmail,
      domain: parsed.asciiDomain,
      mxValid: true,
      mxHostCount: mxResult.mxHostCount,
      suggestedEmail: null,
      reason: 'VALID',
      message: 'Valid email domain verified (mail server records found).',
    };
  }

  async assertValidEmailForSubmission(rawEmail: string): Promise<string> {
    const result = await this.validateEmail(rawEmail);
    if (!result.valid) {
      throw new ValidationError(result.message);
    }
    return result.normalizedEmail;
  }

  clearCacheForTest(): void {
    mxCache.clear();
  }
}

export const emailValidationService = new EmailValidationService();
