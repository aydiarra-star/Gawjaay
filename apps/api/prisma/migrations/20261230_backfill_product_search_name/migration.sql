-- Backfill du nom normalisé de recherche (`Product.searchName`).
--
-- Migration ADDITIVE et IDEMPOTENTE : elle ne modifie QUE les lignes dont
-- `searchName` est NULL (produits créés avant la migration `20261005_marketplace_m3`),
-- ne touche aucune autre colonne, ne supprime aucune ligne et peut être rejouée
-- sans effet de bord (`WHERE "searchName" IS NULL`).
--
-- Pourquoi : la recherche (`/products?search=`, marketplace) interroge
-- `searchName`. Sur PostgreSQL, `contains` est SENSIBLE à la casse : tant que
-- `searchName` reste NULL, le repli sur le nom brut ne retrouve pas « Mangue »
-- en tapant « mangue ». Les anciens produits étaient donc invisibles à la
-- recherche en production, alors que les tests SQLite passaient.
--
-- Normalisation identique à `normalizeForSearch` (@gawjaay/shared) :
--   minuscules -> suppression des diacritiques français -> espaces compactés.
-- `translate()` est utilisé (PostgreSQL uniquement) plutôt qu'une extension
-- (`unaccent`) : aucune extension à installer sur la base de production.

UPDATE "Product"
SET "searchName" = NULLIF(
  btrim(
    regexp_replace(
      translate(
        lower(
          coalesce("name", '') || ' ' ||
          coalesce("description", '') || ' ' ||
          coalesce("format", '')
        ),
        'àâäáãåçéèêëîïíìôöòóõúùûüýÿñ',
        'aaaaaaceeeeiiiiooooouuuuyyn'
      ),
      '\s+', ' ', 'g'
    )
  ),
  ''
)
WHERE "searchName" IS NULL;
