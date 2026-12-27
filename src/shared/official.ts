// Accounts run by the BLOCK RUSH team. Matched by account id (never by nickname, which anyone can
// imitate), so renaming the account keeps the mark and a lookalike name does not get it.
const OFFICIAL_ACCOUNTS: ReadonlySet<string> = new Set([
  '12ea0bf2-dd29-4860-bd20-2dac33067ac7', // 공식_블록러쉬
]);

export function isOfficialAccount(id: string | null | undefined): boolean {
  return !!id && OFFICIAL_ACCOUNTS.has(id);
}
