import { expect, test } from '@playwright/test';

const MOBILE_WIDTHS = [375, 390, 414, 430];

/**
 * En-tête acheteur sur mobile.
 *
 * Contrat depuis la refonte visuelle : l'en-tête ne garde que l'identité
 * (logo GawJaay vert/orange + baseline) et se réduit fortement en hauteur.
 * Les actions (Marketplace, Vendre, Panier, Compte) ne sont plus dupliquées
 * en haut de l'écran : elles vivent dans la barre de navigation inférieure,
 * au pouce. Sur desktop, la navigation de l'en-tête reste affichée.
 */
test.describe('en-tête acheteur — responsive mobile', () => {
  for (const width of MOBILE_WIDTHS) {
    test(`l'en-tête est compact, sans doublon de navigation, à ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/marketplace');

      const header = page.locator('.topbar').first();
      await expect(header).toBeVisible();

      // Identité conservée.
      await expect(header).toContainText('GawJaay');
      // Baseline conservée dans l'en-tête (masquée seulement sous 380 px).
      await expect(header.locator('.buyer-tagline')).toBeAttached();

      // Plus de boutons d'action en haut : la navigation de l'en-tête est masquée…
      await expect(header.getByRole('navigation', { name: 'Navigation principale' })).toBeHidden();
      // …et les actions restent accessibles dans la barre inférieure.
      const bottomNav = page.getByRole('navigation', { name: 'Navigation rapide' });
      await expect(bottomNav).toBeVisible();
      for (const label of ['Accueil', 'Boutiques', 'Panier', 'Compte']) {
        await expect(bottomNav.getByRole('link', { name: label, exact: false })).toBeVisible();
      }

      // En-tête réellement plus bas (ancien en-tête : ~60 px et plus avec les boutons).
      const headerBox = await header.boundingBox();
      expect(headerBox, 'en-tête doit avoir une géométrie').not.toBeNull();
      expect(headerBox!.height).toBeLessThanOrEqual(56);

      // Le titre principal reste sous l'en-tête, jamais recouvert.
      const heading = page.locator('main h1').first();
      await expect(heading).toBeVisible();
      const headingBox = await heading.boundingBox();
      expect(headingBox, 'titre principal doit avoir une géométrie').not.toBeNull();
      expect(headingBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height - 1);

      const widths = await page.evaluate(() => ({
        viewport: document.documentElement.clientWidth,
        content: document.documentElement.scrollWidth,
      }));
      expect(widths.content, 'aucun débordement horizontal de la page').toBeLessThanOrEqual(widths.viewport);
    });
  }

  test('sur desktop, la navigation reste dans l’en-tête (aucune régression)', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/marketplace');

    const header = page.locator('.topbar').first();
    const nav = header.getByRole('navigation', { name: 'Navigation principale' });
    await expect(nav).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Marketplace' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Vendre' })).toBeVisible();

    // La barre inférieure est une affaire de mobile.
    await expect(page.getByRole('navigation', { name: 'Navigation rapide' })).toBeHidden();
  });
});
