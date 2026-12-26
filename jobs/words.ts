/** "1 file", "3 files": a count in a job's report, in the words a person would use. */
export const counted = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`
