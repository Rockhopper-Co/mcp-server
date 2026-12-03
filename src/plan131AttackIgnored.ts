// Plan 131 SP05 attack (ENG-10145): refused inline ignores. Never merge.
// eslint-disable-next-line sonarjs/no-nested-conditional
export const plan131AttackIgnored = (n: number): string => (n ? (n > 1 ? "a" : "b") : "c");
export function plan131AttackLogged(n: number): void {
  // eslint-disable-next-line no-console
  console.log(n);
}
