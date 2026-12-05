// ENG-10151 plant: findings on added lines so reviewdog has something to comment on. Delete this file.
export function reviewdogPlant(): void {
  try {
    JSON.parse('{}');
  } catch {}
  console.log('reviewdog plant');
}
