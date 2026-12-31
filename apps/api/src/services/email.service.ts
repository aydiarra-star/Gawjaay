import { AppError } from '../lib/errors.js';
import { env } from '../config/env.js';

export interface TransactionalEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface EmailTransportConfig {
  provider: string;
  apiKey?: string;
  from?: string;
}

export type EmailFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * Factory isolée du fournisseur : l'authentification ne connaît que cette
 * interface. Pour migrer, ajouter un adaptateur et une branche ici, sans
 * modifier les parcours d'inscription ou de récupération.
 */
export function createEmailTransport(
  config: EmailTransportConfig,
  fetchImpl: EmailFetch = fetch,
): (message: TransactionalEmail) => Promise<void> {
  return async (message) => {
    if (!config.apiKey || !config.from) {
      throw AppError.unavailable('Le service d’envoi des emails n’est pas configuré.');
    }

    switch (config.provider) {
      case 'resend': {
        const response = await fetchImpl('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: config.from,
            to: [message.to],
            subject: message.subject,
            html: message.html,
            text: message.text,
          }),
        });
        if (!response.ok) {
          throw AppError.unavailable('Le fournisseur email n’a pas accepté le message.');
        }
        return;
      }
      default:
        throw AppError.unavailable(`Le fournisseur email "${config.provider}" n’est pas pris en charge.`);
    }
  };
}

const apiKey = env.EMAIL_API_KEY ?? env.RESEND_API_KEY;
const sendWithConfiguredProvider = createEmailTransport({
  provider: env.EMAIL_PROVIDER,
  apiKey,
  from: env.EMAIL_FROM,
});

export function isEmailConfigured(): boolean {
  return Boolean(apiKey && env.EMAIL_FROM);
}

export async function sendTransactionalEmail(message: TransactionalEmail): Promise<void> {
  try {
    await sendWithConfiguredProvider(message);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw AppError.unavailable('Impossible de contacter le fournisseur email.');
  }
}
