import { expect, test } from '@playwright/test';

const API = 'http://localhost:4000/api/v1';

function unique(prefix: string): string {
  return `${prefix}.${Date.now()}.${Math.floor(Math.random() * 10_000)}@gawjaay.test`;
}

test.describe('inscription — commerçants de boutiques de quartier', () => {
  test('inscription boutique : compte, organisation, boutique et tableau de bord', async ({ page }) => {
    const email = unique('boutique');
    const uniqueId = Date.now();

    await page.goto('/register');
    await expect(page.getByRole('heading', { name: 'Créer ma boutique' })).toBeVisible();
    await expect(page.getByText('GawJaay accueille les boutiques de quartier comme vendeurs. Les acheteurs peuvent créer un compte uniquement pour commander.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Bana-bana|ambulant/i })).toHaveCount(0);

    await page.getByLabel('Nom complet').fill('Moussa Diop');
    await page.getByLabel('Téléphone (optionnel)').fill('77 123 45 67');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Mot de passe (8 caractères minimum)').fill('Password123!');
    await page.getByLabel("Nom de l'entreprise").fill(`Boutique de Moussa ${uniqueId}`);
    await page.getByLabel('Nom de la boutique').fill('Boutique Plateau');
    await page.getByLabel('Ville (optionnel)').fill('Dakar');
    await page.getByRole('button', { name: 'Créer mon compte' }).click();

    await expect(page).toHaveURL(/\/app$/);
    await expect(page.getByText('Votre compte est créé : votre boutique est prête.')).toBeVisible();
    await expect(page.getByText("Chiffre d'affaires").first()).toBeVisible();

    await page.reload();
    await expect(page.getByText("Chiffre d'affaires").first()).toBeVisible();
  });

  test('inscription acheteur : aucun faux commerce ni profil vendeur', async ({ page }) => {
    const email = unique('acheteur');
    await page.goto('/register');
    await page.getByRole('button', { name: 'Acheteur' }).click();
    await expect(page.getByRole('heading', { name: 'Créer mon compte acheteur' })).toBeVisible();
    await expect(page.getByLabel("Nom de l'entreprise")).toHaveCount(0);
    await expect(page.getByLabel('Nom de la boutique')).toHaveCount(0);

    await page.getByLabel('Nom complet').fill('Awa Acheteuse');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Mot de passe (8 caractères minimum)').fill('Password123!');
    await page.getByRole('button', { name: 'Créer mon compte acheteur' }).click();

    await expect(page).toHaveURL(/\/marketplace$/);
    await expect(page.getByText('Votre compte acheteur est créé.')).toBeVisible();
  });

  test('l’API refuse les comptes particuliers et ambulants', async ({ page }) => {
    const email = unique('ambulant');
    const response = await page.request.post(`${API}/auth/register`, {
      data: {
        accountType: 'INDIVIDUAL',
        email,
        password: 'Password123!',
        fullName: 'Awa Ndiaye',
        region: 'Dakar',
      },
    });
    expect(response.status()).toBe(400);
    const body = await response.json();
    expect(body.error.message).toContain('vendeurs ambulants');
    const login = await page.request.post(`${API}/auth/login`, { data: { email, password: 'Password123!' } });
    expect(login.status()).toBe(401);
  });

  test('mot de passe trop court : message explicite et aucun compte créé', async ({ page }) => {
    const email = unique('court');
    await page.goto('/register');
    await page.getByLabel('Nom complet').fill('Test Court');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Mot de passe (8 caractères minimum)').fill('court');
    await page.getByLabel("Nom de l'entreprise").fill('Boutique Test');
    await page.getByLabel('Nom de la boutique').fill('Boutique Centre');
    await page.getByRole('button', { name: 'Créer mon compte' }).click();

    await expect(page.getByText('Le mot de passe doit contenir au moins 8 caractères.')).toBeVisible();
    await expect(page).toHaveURL(/\/register$/);
    const response = await page.request.post(`${API}/auth/login`, { data: { email, password: 'court' } });
    expect(response.status()).toBe(401);
  });

  test('email déjà utilisé : erreur explicite sur le champ email', async ({ page }) => {
    const email = unique('doublon');
    const created = await page.request.post(`${API}/auth/register`, {
      data: {
        accountType: 'BUSINESS',
        email,
        password: 'Password123!',
        fullName: 'Premier Compte',
        organizationName: 'Entreprise Test',
        storeName: 'Boutique Test',
        region: 'Dakar',
      },
    });
    expect(created.status()).toBe(201);

    await page.goto('/register');
    await page.getByLabel('Nom complet').fill('Second Compte');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Mot de passe (8 caractères minimum)').fill('Password123!');
    await page.getByLabel("Nom de l'entreprise").fill('Autre Entreprise');
    await page.getByLabel('Nom de la boutique').fill('Autre Boutique');
    await page.getByRole('button', { name: 'Créer mon compte' }).click();

    await expect(page.getByText('Un compte existe déjà avec cet email').first()).toBeVisible();
    await expect(page).toHaveURL(/\/register$/);
  });
  test('renouvelle la session depuis le cookie HttpOnly après expiration du jeton d’accès', async ({ page }) => {
    const email = unique('refresh-browser');
    const uniqueId = Date.now();

    await page.goto('/register');
    await page.getByLabel('Nom complet').fill('Test Renouvellement');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Mot de passe (8 caractères minimum)').fill('Password123!');
    await page.getByLabel("Nom de l'entreprise").fill(`Entreprise Refresh ${uniqueId}`);
    await page.getByLabel('Nom de la boutique').fill('Boutique Refresh');
    await page.getByRole('button', { name: 'Créer mon compte' }).click();
    await expect(page).toHaveURL((url) => url.pathname.endsWith('/app'));

    // Simule un access token expiré sans toucher au cookie HttpOnly de refresh.
    await page.evaluate(() => localStorage.setItem('gawjaay.accessToken', 'expired-access-token'));
    await page.reload();

    // Le premier appel protégé reçoit 401, la rotation du cookie renouvelle la session.
    await expect(page.getByText("Chiffre d'affaires").first()).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname.endsWith('/app'));
    const accessToken = await page.evaluate(() => localStorage.getItem('gawjaay.accessToken'));
    expect(accessToken).toBeTruthy();
    expect(accessToken).not.toBe('expired-access-token');
  });

});
