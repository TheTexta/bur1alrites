import { LoginForm } from "./login-form";
import { Workspace } from "@/lib/shared-cms/react";

type SearchParams = Promise<{ expired?: string; next?: string }>;

function safeDestination(value: string | undefined) {
  return value?.startsWith("/admin/dashboard") ? value : "/admin/dashboard";
}

export default async function AdminLoginPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const destination = safeDestination(params.next);

  return (
    <Workspace title="bur1alrites / CMS">
      <main className="cms-body">
        <div className="cms-login">
          <h1 className="cms-title">Sign in</h1>
          <p className="cms-note">Manage gallery clips, metadata and publication. Use an account with access to this site.</p>
          <LoginForm
            destination={destination}
            initialMessage={params.expired ? "Your session ended. Sign in to continue." : ""}
          />
        </div>
      </main>
    </Workspace>
  );
}
