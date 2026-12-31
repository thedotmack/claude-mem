/**
 * `BugFix` finds `bugfix`. Built-in types and concepts are lowercase and compared
 * exactly; the value as given stays, for a custom mode that has capitals.
 */
export function withLowercase(values: any[]): any[] {
  return [...new Set(values.flatMap(value => typeof value === 'string' ? [value, value.toLowerCase()] : [value]))];
}
