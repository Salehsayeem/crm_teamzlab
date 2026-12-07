import BillingView from "@/components/features/billing/billing-view";

/**
 * 02_AppFlow §2: /app/settings/billing (Owner only) — plan cards, usage vs
 * limits, bKash/Nagad/Stripe checkout (honest pending states), invoices,
 * manual-invoice fallback (FR-903/904). P3.15.
 */
export default function BillingPage() {
  return <BillingView />;
}
