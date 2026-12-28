/**
 * One client address per test account. Sign-up, mail confirmation and sign-in are rate limited per client address
 * (sign-in: 10 per 15 minutes) and every case calls from localhost, so a run with more accounts would be refused.
 * The header is honoured outside production only; the product limits stay as they are.
 */
export function clientAddressHeaders() {
  const part = () => Math.floor(Math.random() * 250);
  return { "x-forwarded-for": `10.82.${part()}.${part()}` };
}
