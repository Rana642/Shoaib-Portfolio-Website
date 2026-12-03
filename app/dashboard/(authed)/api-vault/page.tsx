import { PageHeader } from "@/components/dashboard/ui";
import ApiVaultPanel from "@/components/dashboard/vault/ApiVaultPanel";
import { isApiVaultCryptoConfigured } from "@/lib/api-vault-crypto";

export const dynamic = "force-dynamic";
export const metadata = { title: "API Vault" };

/** The API Vault, on its own page again (Shoaib, 2026-12-03: "password vault
 *  se bahar nikalo"). Its keys are encrypted with the server key, so the
 *  dashboard login is enough; the master password guards only the Password
 *  Vault. Values can also be pushed from a local file with
 *  scripts/api-vault-push.mjs. */
export default function ApiVaultPage() {
  return (
    <>
      <PageHeader
        title="API Vault"
        description="API keys the server, the crons and the MCP tools use. Stored encrypted with the server key."
      />
      <ApiVaultPanel ready={isApiVaultCryptoConfigured} />
    </>
  );
}
