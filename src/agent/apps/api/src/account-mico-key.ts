import { productBrand } from "@mycellios/contracts";
import { readBoundedJsonResponse } from "@mycellios/core";
import { z } from "zod";

const Account = z.object({ object: z.literal("account"), user_id: z.string().min(1) });

/**
 * Called only after matching the exact local grant for the supplied secret and Mico.
 * The account service owns revocation. Never send the key to a configured model host.
 */
export async function verifyAccountMicoKey(token: string): Promise<boolean> {
  const signal = AbortSignal.timeout(5_000);
  try {
    const response = await fetch(`${productBrand.apiBaseUrl}/account`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal,
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return false;
    }
    return Account.safeParse(await readBoundedJsonResponse<unknown>(response, 16_384, signal)).success;
  } catch {
    return false;
  }
}
