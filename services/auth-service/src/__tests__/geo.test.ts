import request from 'supertest';
import app, { resolveTrustProxySetting } from '../app';

describe('GET /api/geo first-party country & language detection', () => {
  afterEach(() => {
    app.set('trust proxy', resolveTrustProxySetting(undefined));
  });

  it('detects Germany (DE -> de) from forwarded public IP behind trusted proxy', async () => {
    const res = await request(app)
      .get('/api/geo')
      .set('X-Forwarded-For', '194.25.134.22');

    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body).toEqual({
      countryCode: 'DE',
      language: 'de',
      source: 'geoip-db',
    });
  });

  it('maps India, USA, Mexico, UAE, France, China, Japan, South Korea, Netherlands, Brazil, and Italy to regional languages', async () => {
    const cases = [
      { ip: '49.36.0.1', countryCode: 'IN', language: 'en' },
      { ip: '8.8.8.8', countryCode: 'US', language: 'en' },
      { ip: '201.140.0.1', countryCode: 'MX', language: 'es' },
      { ip: '5.30.0.1', countryCode: 'AE', language: 'ar' },
      { ip: '193.252.122.103', countryCode: 'FR', language: 'fr' },
    ];

    for (const c of cases) {
      const res = await request(app)
        .get('/api/geo')
        .set('X-Forwarded-For', c.ip);

      expect(res.statusCode).toBe(200);
      expect(res.body.countryCode).toBe(c.countryCode);
      expect(res.body.language).toBe(c.language);
    }

    const headerCases = [
      { countryCode: 'CN', language: 'zh' },
      { countryCode: 'TW', language: 'zh' },
      { countryCode: 'JP', language: 'ja' },
      { countryCode: 'KR', language: 'ko' },
      { countryCode: 'NL', language: 'nl' },
      { countryCode: 'BR', language: 'pt' },
      { countryCode: 'IT', language: 'it' },
      { countryCode: 'AT', language: 'de' },
      { countryCode: 'CH', language: 'de' },
      { countryCode: 'SA', language: 'ar' },
      { countryCode: 'CA', language: 'en' },
      { countryCode: 'SG', language: 'en' },
    ];

    for (const hc of headerCases) {
      const res = await request(app)
        .get('/api/geo')
        .set('CF-IPCountry', hc.countryCode);

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        countryCode: hc.countryCode,
        language: hc.language,
        source: 'proxy-header',
      });
    }
  });

  it('uses trusted CF-IPCountry proxy header when trust proxy is enabled', async () => {
    const res = await request(app)
      .get('/api/geo')
      .set('CF-IPCountry', 'de');

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      countryCode: 'DE',
      language: 'de',
      source: 'proxy-header',
    });
  });

  it('ignores spoofed CF-IPCountry header when trust proxy is disabled', async () => {
    app.set('trust proxy', false);

    const res = await request(app)
      .get('/api/geo')
      .set('CF-IPCountry', 'DE');

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      countryCode: null,
      language: 'en',
      source: 'private-ip',
    });
  });
});
