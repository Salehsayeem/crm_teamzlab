import { Suspense } from "react";
import ContactsView from "@/components/features/contacts/contacts-view";

/**
 * 02_AppFlow §2: /app/contacts (all roles) — table with search + filters,
 * bulk bar on select; Import & Export buttons always visible (FR-204).
 * Suspense wraps the client view because it reads URL search params
 * (back-preserves-filters, §6). P3.8.
 */
export default function ContactsPage() {
  return (
    <Suspense fallback={null}>
      <ContactsView />
    </Suspense>
  );
}
