import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EmailConfigError,
  EmailSendError,
  passwordResetEmail,
  sendEmail,
  verificationEmail,
} from '@/lib/email';

const msg = verificationEmail('joueur@example.test', 'https://site.test/auth/verify?token=SECRETLINK123');
const KEY = 'cle-secrete-de-test';

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('BREVO_API_KEY', '');
  vi.stubEnv('EMAIL_FROM', '');
  vi.stubEnv('EMAIL_FROM_NAME', '');
  vi.stubEnv('BREVO_API_URL', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('sendEmail', () => {
  it('sans clé en développement : journalise le message (avec le lien) et n\'appelle pas Brevo', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await sendEmail(msg);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(info.mock.calls.flat().join('\n')).toContain('SECRETLINK123');
  });

  it('sans clé en production : échoue bruyamment et ne journalise pas le lien', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(sendEmail(msg)).rejects.toBeInstanceOf(EmailConfigError);
    expect(JSON.stringify([info.mock.calls, log.mock.calls])).not.toContain('SECRETLINK123');
  });

  it('avec clé : POST sur BREVO_API_URL avec api-key et le JSON Brevo', async () => {
    vi.stubEnv('BREVO_API_KEY', KEY);
    vi.stubEnv('EMAIL_FROM', 'no-reply@example.test');
    vi.stubEnv('EMAIL_FROM_NAME', 'CodeInQuest Test');
    vi.stubEnv('BREVO_API_URL', 'http://127.0.0.1:1/v3/smtp/email');
    const fetchMock = vi.fn().mockResolvedValue({ status: 201 });
    vi.stubGlobal('fetch', fetchMock);
    await sendEmail(msg);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:1/v3/smtp/email');
    expect(init.method).toBe('POST');
    expect(init.headers['api-key']).toBe(KEY);
    expect(JSON.parse(init.body)).toMatchObject({
      sender: { name: 'CodeInQuest Test', email: 'no-reply@example.test' },
      to: [{ email: 'joueur@example.test' }],
      subject: msg.subject,
      htmlContent: msg.html,
      textContent: msg.text,
    });
  });

  it('refus de Brevo : lève sans clé ni lien dans l\'erreur', async () => {
    vi.stubEnv('BREVO_API_KEY', KEY);
    vi.stubEnv('EMAIL_FROM', 'no-reply@example.test');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 401 }));
    const error = await sendEmail(msg).catch((e) => e);
    expect(error).toBeInstanceOf(EmailSendError);
    expect(error.message).not.toContain(KEY);
    expect(error.message).not.toContain('SECRETLINK123');
  });

  it('réseau en échec : lève une EmailSendError sans détail', async () => {
    vi.stubEnv('BREVO_API_KEY', KEY);
    vi.stubEnv('EMAIL_FROM', 'no-reply@example.test');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error(`boom ${KEY}`)));
    const error = await sendEmail(msg).catch((e) => e);
    expect(error).toBeInstanceOf(EmailSendError);
    expect(error.message).not.toContain(KEY);
  });

  it('avec clé mais sans EMAIL_FROM : erreur de configuration', async () => {
    vi.stubEnv('BREVO_API_KEY', KEY);
    await expect(sendEmail(msg)).rejects.toBeInstanceOf(EmailConfigError);
  });
});

describe('modèles', () => {
  it('sont en français et contiennent le lien en HTML et en texte', () => {
    const reset = passwordResetEmail('a@example.test', 'https://site.test/auth/reset-password?token=abc&x=<y>');
    expect(reset.subject).toMatch(/mot de passe/i);
    expect(reset.text).toContain('https://site.test/auth/reset-password?token=abc&x=<y>');
    expect(reset.html).toContain('token=abc&amp;x=&lt;y&gt;'); // HTML échappé
    expect(msg.text).toContain('24 heures');
    expect(reset.text).toContain('1 heure');
  });
});
