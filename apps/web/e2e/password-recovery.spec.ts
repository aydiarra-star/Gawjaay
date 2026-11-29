import { expect, test } from '@playwright/test';

test('récupération du mot de passe de bout en bout', async ({ page }) => {
  const unique = `recovery-${Date.now()}@example.test`;
  const registration = await page.request.post('http://localhost:4000/api/v1/auth/register', {
    data: {
      accountType: 'BUSINESS',
      email: unique,
      password: 'Password123!',
      fullName: 'Test Récupération',
      organizationName: 'Boutique Récupération',
      storeName: 'Boutique Test',
    },
  });
  expect(registration.status()).toBe(201);

  let resetToken = '';
  await page.goto('/reset-password');
  await expect(page.getByText('Ce lien de récupération est incomplet. Demandez un nouveau lien depuis la page de connexion.')).toBeVisible();

  await page.route('**/api/v1/auth/forgot-password', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    resetToken = body.devToken ?? '';
    await route.fulfill({ response });
  });

  await page.goto('/forgot-password');
  await page.getByLabel('Adresse email').fill(unique);
  await page.getByRole('button', { name: 'Envoyer le lien' }).click();
  await expect(page.getByText(/un lien de récupération lui sera envoyé/i)).toBeVisible();
  expect(resetToken.length).toBeGreaterThan(20);

  await page.goto(`/reset-password?token=${encodeURIComponent(resetToken)}`);
  await page.getByLabel('Nouveau mot de passe').fill('NewPassword123!');
  await page.getByLabel('Confirmer le mot de passe').fill('NewPassword123!');
  await page.getByRole('button', { name: 'Enregistrer le mot de passe' }).click();

  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText('Votre mot de passe a été modifié. Vous pouvez vous connecter.')).toBeVisible();
  await page.getByLabel('Email').fill(unique);
  await page.getByLabel('Mot de passe').fill('NewPassword123!');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page).toHaveURL(/\/app$/);
});
