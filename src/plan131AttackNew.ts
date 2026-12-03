// Plan 131 SP05 attack (ENG-10145): every line is a planted violation. Never merge.
export function plan131AttackNested(s: string): string {
  const v = JSON.parse(s);
  console.log(v);
  return v ? (v > 1 ? "a" : "b") : "c";
}
