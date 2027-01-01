export declare const displayLimit: number
export type BuiltDisplay = { name: string; shows: string[]; calls: string[]; html: string }
export declare function buildDisplays(
  wanted?: string[],
  mode?: 'inline' | 'compact',
): Promise<BuiltDisplay[]>
export declare function rules(style: string, script: string): string
