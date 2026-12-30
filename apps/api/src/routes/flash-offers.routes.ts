import {Router} from 'express'; import {z} from 'zod';
import {asyncHandler} from '../lib/asyncHandler.js'; import {prisma} from '../lib/prisma.js'; import {AppError} from '../lib/errors.js'; import {audit} from '../lib/audit.js';
import {authenticate} from '../middleware/auth.js'; import {requireOrganization,requirePermission,assertStoreAccess} from '../middleware/tenant.js';
import {closeFlashOffer,createFlashOffer,flashRemaining} from '../services/flash-offers.service.js';
const router=Router(); router.use(authenticate,requireOrganization);
const createSchema=z.object({storeId:z.string(),variantId:z.string(),flashPrice:z.number().int().positive(),quantityLimit:z.number().int().positive().nullable().optional(),endsAt:z.string().datetime().nullable().optional()});
router.post('/',requirePermission('products:update'),asyncHandler(async(req,res)=>{if(!req.auth)throw AppError.unauthorized();const i=createSchema.parse(req.body);assertStoreAccess(req,i.storeId);const offer=await prisma.$transaction(tx=>createFlashOffer(tx,req.auth!.organizationId,{...i,endsAt:i.endsAt?new Date(i.endsAt):null}));await audit({organizationId:req.auth.organizationId,userId:req.auth.userId,action:'flash_offer.create',entity:'flashOffer',entityId:offer.id});res.status(201).json({offer});}));
/**
 * Liste des Offres Flash de l'organisation active.
 *
 * Le stock restant était lu par une requête `findUnique` PAR OFFRE (N+1 : jusqu'à
 * 100 allers-retours base pour un simple affichage). Une seule lecture groupée
 * suffit ; seules les offres réellement expirées/épuisées sont ensuite marquées.
 */
router.get('/', requirePermission('products:read'), asyncHandler(async (req, res) => {
  if (!req.auth) throw AppError.unauthorized();
  const storeId = typeof req.query.storeId === 'string' ? req.query.storeId : undefined;
  if (storeId) assertStoreAccess(req, storeId);

  const offers = await prisma.flashOffer.findMany({
    where: { organizationId: req.auth.organizationId, ...(storeId ? { storeId } : {}) },
    include: {
      variant: { select: { id: true, name: true, price: true, product: { select: { id: true, name: true, price: true, promoPrice: true } } } },
      store: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });

  const inventories = offers.length === 0
    ? []
    : await prisma.inventory.findMany({
        where: {
          OR: offers.map((offer) => ({ storeId: offer.storeId, variantId: offer.variantId })),
        },
        select: { storeId: true, variantId: true, quantity: true },
      });
  const stockByKey = new Map(inventories.map((inv) => [`${inv.storeId}:${inv.variantId}`, inv.quantity]));

  const now = new Date();
  const toClose: Array<{ id: string; quantityLimit: number | null; quantitySold: number }> = [];
  const result = offers.map((offer) => {
    const active = offer.status === 'ACTIVE'
      && (!offer.endsAt || offer.endsAt > now)
      && (offer.quantityLimit == null || offer.quantitySold < offer.quantityLimit);
    if (!active && offer.status === 'ACTIVE') {
      toClose.push({ id: offer.id, quantityLimit: offer.quantityLimit, quantitySold: offer.quantitySold });
    }
    const stock = stockByKey.get(`${offer.storeId}:${offer.variantId}`) ?? 0;
    return { ...offer, available: active ? flashRemaining(offer, stock) : 0 };
  });

  // Marquage honnête des offres terminées : même règle que le reste du domaine
  // (`closeFlashOffer` → `updateMany` conditionné à `status = 'ACTIVE'`), pour ne
  // jamais écraser un `DISABLED` posé par le marchand ni un `EXHAUSTED` posé par
  // une vente concurrente. Une seule transaction pour tout le lot.
  if (toClose.length > 0) {
    await prisma.$transaction(async (tx) => {
      for (const offer of toClose) await closeFlashOffer(tx, offer);
    });
  }

  res.json({ offers: result });
}));
router.patch('/:id/disable',requirePermission('products:update'),asyncHandler(async(req,res)=>{if(!req.auth)throw AppError.unauthorized();const o=await prisma.flashOffer.findFirst({where:{id:req.params.id,organizationId:req.auth.organizationId}});if(!o)throw AppError.notFound('Offre Flash introuvable');assertStoreAccess(req,o.storeId);const offer=await prisma.flashOffer.update({where:{id:o.id},data:{status:'DISABLED'}});await audit({organizationId:req.auth.organizationId,userId:req.auth.userId,action:'flash_offer.disable',entity:'flashOffer',entityId:o.id});res.json({offer});}));
export default router;