import { expect, type Page } from '@playwright/test';

/**
 * Déploie le panneau de filtres secondaires de la marketplace.
 *
 * Sur mobile, le panneau est replié par défaut (il repoussait les produits hors
 * de l'écran) ; sur desktop, il est toujours ouvert et cette fonction ne fait
 * rien d'autre que vérifier sa présence. Les assertions des tests restent
 * identiques : seule l'ouverture explicite du panneau est ajoutée.
 */
export async function openFilters(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Filtres', exact: true });
  if (await toggle.isVisible()) {
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  }
  await expect(page.getByRole('button', { name: 'Appliquer les filtres' })).toBeVisible();
}
