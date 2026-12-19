const digitsOf = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");

/** The business number(s) a call is about: all of them, or those whose digits end with `number` (a leading 0 is dropped, so "0998" and "03173330998" both work). */
export function pickAccounts<A extends { display_phone: string | null }>(accounts: A[], number?: string): A[] {
  const want = digitsOf(number).replace(/^0/, "");
  if (!want) return accounts;
  return accounts.filter((a) => digitsOf(a.display_phone).endsWith(want));
}
