import AuthGuard from "@/components/auth/guard";

// Auth routes (02_AppFlow §2): no auth required, but a VALID session bounces
// to the default landing ("/" until the /today app shell lands at M1).
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <AuthGuard>{children}</AuthGuard>;
}
