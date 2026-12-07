import type { Deal } from "@/lib/api/deals";

/**
 * FR-307 won→dues handoff (P3.9 → P3.12 contract). 02_AppFlow §3 routes the
 * won-sheet action to /app/dues/new?deal=<id> — P3.12 builds that page; P3.9
 * only computes the prefill payload. Money rides the deal's value STRING
 * untouched (never a float); `needsContact` is the honest guard: DuesCreateIn
 * requires contact_id while deals allow none, so the dues form must collect
 * one when the deal has no linked contact.
 */
export type DuesHandoff = {
  dealId: string;
  title: string;
  total: string;
  contactId: string | null;
  needsContact: boolean;
};

export function buildDuesHandoff(deal: Deal): DuesHandoff {
  return {
    dealId: deal.id,
    title: deal.title,
    total: deal.value,
    contactId: deal.contact_id,
    needsContact: deal.contact_id === null,
  };
}
