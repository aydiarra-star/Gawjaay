import { expect, type Page } from '@playwright/test';

/**
 * Déploie le panneau de filtres secondaires de la marketplace.
 *
 * Sur mobile, le panneau est replié par défaut (il repoussait les produits hors
 * de l'écran) ; sur desktop, il est toujours ouvert. La fonction est donc un
 * no-op sur desktop et ouvre le panneau au doigt sur mobile, puis vérifie qu'il
 * est réellement utilisable. Les assertions des tests restent identiques :
 * seule l'ouverture explicite du panneau est ajoutée.
 */
export async function openFilters(page: Page): Promise<void> {
  const panel = page.locator('#mkt-filters-panel');
  if (!(await panel.isVisible())) {
    // Le libellé du bouton devient « Masquer » une fois le panneau ouvert :
    // on cible donc l'état replié, puis on vérifie le panneau (et non le bouton).
    await page.getByRole('button', { name: 'Filtres', exact: true }).click();
    await expect(panel).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'Appliquer les filtres' })).toBeVisible();
}
