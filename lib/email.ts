// Envoi d'emails transactionnels via l'API Brevo (même contrat d'appel que le
// projet monkey-run_V2) : POST {BREVO_API_URL} avec l'en-tête `api-key`.
//
// Variables d'environnement :
//   BREVO_API_KEY    clé API Brevo (posée sur le serveur, jamais dans le dépôt)
//   EMAIL_FROM       adresse expéditrice (domaine vérifié dans Brevo)
//   EMAIL_FROM_NAME  nom affiché de l'expéditeur (défaut : CodeInQuest)
//   BREVO_API_URL    surcharge de l'URL de l'API (tests / faux serveur local)
//
// Sans BREVO_API_KEY : en développement le message est écrit dans la console
// serveur ; en production l'envoi échoue bruyamment (EmailConfigError).
// Aucune clé ni aucun lien de jeton n'est jamais journalisé en production.

export const DEFAULT_BREVO_URL = 'https://api.brevo.com/v3/smtp/email';
const BREVO_TIMEOUT_MS = 8000;

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export class EmailConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmailConfigError';
  }
}

export class EmailSendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmailSendError';
  }
}

export async function sendEmail(message: EmailMessage): Promise<void> {
  const apiKey = process.env.BREVO_API_KEY;
  const isProduction = process.env.NODE_ENV === 'production';

  if (!apiKey) {
    if (isProduction) {
      throw new EmailConfigError('BREVO_API_KEY manquante : impossible d\'envoyer des emails en production');
    }
    // Développement : le texte contient le lien, utile pour tester sans Brevo.
    console.info(`[email:dev] À : ${message.to}\n[email:dev] Objet : ${message.subject}\n${message.text}`);
    return;
  }

  const fromEmail = process.env.EMAIL_FROM;
  if (!fromEmail) {
    throw new EmailConfigError('EMAIL_FROM manquante : expéditeur inconnu');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BREVO_TIMEOUT_MS);
  let status: number;
  try {
    const response = await fetch(process.env.BREVO_API_URL || DEFAULT_BREVO_URL, {
      method: 'POST',
      headers: { 'api-key': apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: process.env.EMAIL_FROM_NAME || 'CodeInQuest', email: fromEmail },
        to: [{ email: message.to }],
        subject: message.subject,
        htmlContent: message.html,
        textContent: message.text,
      }),
      signal: controller.signal,
    });
    status = response.status;
  } catch {
    // Pas de détail de l'erreur : il pourrait contenir l'URL ou des en-têtes.
    throw new EmailSendError('Brevo injoignable ou délai dépassé');
  } finally {
    clearTimeout(timer);
  }

  if (status !== 200 && status !== 201) {
    // Jamais le corps de la réponse ni de la requête dans l'erreur.
    throw new EmailSendError(`Brevo a refusé l'envoi (HTTP ${status})`);
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function layout(title: string, intro: string, button: string, link: string, outro: string): { html: string; text: string } {
  const href = escapeHtml(link);
  const html = `<!doctype html>
<html lang="fr">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:24px;background:#0f1320;color:#e9edf8;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5">
  <div style="max-width:480px;margin:0 auto;background:#1b2133;border:3px solid #5a6c9a;padding:24px">
    <p style="margin:0 0 12px;font-size:22px;font-weight:bold;color:#ffc53d">${escapeHtml(title)}</p>
    <p style="margin:0 0 24px">${escapeHtml(intro)}</p>
    <p style="margin:0 0 24px"><a href="${href}" style="display:inline-block;padding:12px 20px;background:#ffc53d;color:#231a00;border:3px solid #8c6600;text-decoration:none;font-weight:bold">${escapeHtml(button)}</a></p>
    <p style="margin:0 0 8px;color:#8a93ad;font-size:14px">Le bouton ne fonctionne pas ? Copiez ce lien dans votre navigateur :</p>
    <p style="margin:0 0 24px;font-size:14px;word-break:break-all"><a href="${href}" style="color:#e9edf8">${href}</a></p>
    <p style="margin:0;color:#8a93ad;font-size:14px">${escapeHtml(outro)}</p>
  </div>
</body>
</html>`;
  const text = `${title}\n\n${intro}\n\n${button} : ${link}\n\n${outro}\n`;
  return { html, text };
}

export function verificationEmail(to: string, link: string): EmailMessage {
  const subject = 'Confirmez votre compte CodeInQuest';
  return {
    to,
    subject,
    ...layout(
      'Bienvenue sur CodeInQuest',
      'Confirmez votre adresse email pour activer votre compte et commencer à grimper dans le classement. Le lien est valable 24 heures.',
      'Confirmer mon email',
      link,
      'Vous n\'avez pas créé de compte ? Ignorez cet email, rien ne se passera.',
    ),
  };
}

export function passwordResetEmail(to: string, link: string): EmailMessage {
  const subject = 'Réinitialisation de votre mot de passe CodeInQuest';
  return {
    to,
    subject,
    ...layout(
      'Réinitialiser votre mot de passe',
      'Une réinitialisation de mot de passe a été demandée pour votre compte. Le lien est valable 1 heure et ne peut servir qu\'une fois.',
      'Choisir un nouveau mot de passe',
      link,
      'Vous n\'êtes pas à l\'origine de cette demande ? Ignorez cet email, votre mot de passe reste inchangé.',
    ),
  };
}
