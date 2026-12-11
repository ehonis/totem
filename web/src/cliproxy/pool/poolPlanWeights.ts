/** Codex plan prices in units of a $20 Plus subscription. */
export function codexPlanWeight(plan?: string | null): number {
  const label = plan?.trim().toLowerCase().replace(/^chatgpt[\s_-]+/, '').replace(/[\s_-]+/g, '')
  switch (label) {
    case 'pro':
    case 'promax':
      return 10
    case 'prolite':
      return 5
    case 'team':
      return 1.5
    case 'business':
      return 1.25
    default:
      return 1
  }
}
