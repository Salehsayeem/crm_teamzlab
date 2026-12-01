import ContactDetail from "@/components/features/contacts/contact-detail";

/** 02_AppFlow §2: /app/contacts/[id] (all roles) — contact 360 timeline (FR-207). P3.8. */
export default async function ContactPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ContactDetail id={id} />;
}
