import { describe, expect, it, vi } from 'vitest';
import { createEmailTransport } from '../src/services/email.service.js';

const message = {
  to: 'client@example.test',
  subject: 'Réinitialisation GawJaay',
  html: '<p>Bonjour</p>',
  text: 'Bonjour',
};

describe('email transport', () => {
  it('envoie un email via Resend avec une requête HTTPS', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    const send = createEmailTransport({
      provider: 'resend',
      apiKey: 're_test_key',
      from: 'GawJaay <noreply@example.test>',
    }, fetchImpl);

    await expect(send(message)).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledWith('https://api.resend.com/emails', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer re_test_key' }),
    }));
    const options = fetchImpl.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(options.body))).toMatchObject({
      from: 'GawJaay <noreply@example.test>',
      to: ['client@example.test'],
      subject: 'Réinitialisation GawJaay',
    });
  });

  it('refuse un fournisseur non encore implémenté', async () => {
    const send = createEmailTransport({ provider: 'autre', apiKey: 'key', from: 'noreply@example.test' });
    await expect(send(message)).rejects.toThrow('pas pris en charge');
  });

  it('refuse une configuration incomplète sans envoyer de requête', async () => {
    const fetchImpl = vi.fn();
    const send = createEmailTransport({ provider: 'resend', from: 'noreply@example.test' }, fetchImpl);
    await expect(send(message)).rejects.toThrow('pas configuré');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('signale un refus HTTP du fournisseur', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
    const send = createEmailTransport({ provider: 'resend', apiKey: 'bad', from: 'noreply@example.test' }, fetchImpl);
    await expect(send(message)).rejects.toThrow('n’a pas accepté');
  });
});
