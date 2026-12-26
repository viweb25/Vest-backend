import { Router, Request, Response } from 'express';
import geoip from 'geoip-lite';
import net from 'net';
import { normalizeIp, resolveClientIp } from '../middleware/rate-limit.middleware';

export type SupportedLanguage =
  | 'en'
  | 'ta'
  | 'es'
  | 'ar'
  | 'fr'
  | 'de'
  | 'zh'
  | 'ja'
  | 'ko'
  | 'nl'
  | 'pt'
  | 'it';

export const COUNTRY_LANGUAGE_MAP: Record<string, SupportedLanguage> = {
  // English markets
  IN: 'en',
  US: 'en',
  GB: 'en',
  UK: 'en',
  CA: 'en',
  AU: 'en',
  NZ: 'en',
  SG: 'en',
  IE: 'en',
  ZA: 'en',
  PH: 'en',
  NG: 'en',
  KE: 'en',
  MY: 'en',
  // German markets (DACH)
  DE: 'de',
  AT: 'de',
  CH: 'de',
  LI: 'de',
  // Spanish markets (Spain & Latin America)
  ES: 'es',
  MX: 'es',
  CO: 'es',
  AR: 'es',
  CL: 'es',
  PE: 'es',
  EC: 'es',
  CR: 'es',
  PA: 'es',
  UY: 'es',
  VE: 'es',
  BO: 'es',
  PY: 'es',
  GT: 'es',
  DO: 'es',
  HN: 'es',
  SV: 'es',
  NI: 'es',
  CU: 'es',
  PR: 'es',
  // Arabic markets (GCC & MENA)
  AE: 'ar',
  SA: 'ar',
  QA: 'ar',
  KW: 'ar',
  BH: 'ar',
  OM: 'ar',
  JO: 'ar',
  EG: 'ar',
  IQ: 'ar',
  LB: 'ar',
  MA: 'ar',
  DZ: 'ar',
  TN: 'ar',
  LY: 'ar',
  YE: 'ar',
  SD: 'ar',
  PS: 'ar',
  // French markets
  FR: 'fr',
  BE: 'fr',
  LU: 'fr',
  MC: 'fr',
  // Chinese markets
  CN: 'zh',
  TW: 'zh',
  HK: 'zh',
  MO: 'zh',
  // East Asian markets
  JP: 'ja',
  KR: 'ko',
  // Dutch markets
  NL: 'nl',
  SR: 'nl',
  // Portuguese markets
  BR: 'pt',
  PT: 'pt',
  AO: 'pt',
  MZ: 'pt',
  // Italian markets
  IT: 'it',
  SM: 'it',
};

export function mapCountryToLanguage(countryCode?: string | null): SupportedLanguage {
  if (!countryCode) return 'en';
  const normalized = countryCode.trim().toUpperCase();
  return COUNTRY_LANGUAGE_MAP[normalized] ?? 'en';
}

export function isPrivateOrLocalIp(ip: string): boolean {
  const normalized = normalizeIp(ip);
  if (!normalized || normalized === 'unknown') return true;
  if (normalized === '::1' || normalized === '127.0.0.1' || normalized === '0.0.0.0') {
    return true;
  }

  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map((n) => Number.parseInt(n, 10));
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  const lower = normalized.toLowerCase();
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) {
    return true;
  }
  return false;
}

function readTrustedProxyCountryHeader(req: Request): string | null {
  const trustProxyFn = req.app?.get?.('trust proxy fn') as
    | ((addr: string, hopIndex: number) => boolean)
    | undefined;
  const socketIp = normalizeIp(req.socket?.remoteAddress);
  const directPeerTrusted =
    typeof trustProxyFn === 'function' && socketIp ? trustProxyFn(socketIp, 0) : false;

  if (!directPeerTrusted) {
    return null;
  }

  const candidates = [
    req.headers['cf-ipcountry'],
    req.headers['x-vercel-ip-country'],
    req.headers['cloudfront-viewer-country'],
    req.headers['x-country-code'],
  ];

  for (const raw of candidates) {
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (!value) continue;
    const trimmed = value.trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(trimmed) && trimmed !== 'XX' && trimmed !== 'T1') {
      return trimmed;
    }
  }

  return null;
}

const router = Router();

router.get('/', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Vary', 'X-Forwarded-For, CF-IPCountry, X-Country-Code');

  const headerCountry = readTrustedProxyCountryHeader(req);
  if (headerCountry) {
    return res.json({
      countryCode: headerCountry,
      language: mapCountryToLanguage(headerCountry),
      source: 'proxy-header',
    });
  }

  const clientIp = resolveClientIp(req);
  if (isPrivateOrLocalIp(clientIp)) {
    return res.json({
      countryCode: null,
      language: 'en' as SupportedLanguage,
      source: 'private-ip',
    });
  }

  try {
    const lookup = geoip.lookup(clientIp);
    const detected = lookup?.country ? lookup.country.trim().toUpperCase() : null;
    if (detected && /^[A-Z]{2}$/.test(detected)) {
      return res.json({
        countryCode: detected,
        language: mapCountryToLanguage(detected),
        source: 'geoip-db',
      });
    }
  } catch {
    // Fall through gracefully
  }

  return res.json({
    countryCode: null,
    language: 'en' as SupportedLanguage,
    source: 'unknown',
  });
});

export default router;
